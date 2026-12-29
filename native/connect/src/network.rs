use super::*;
use mdns_sd::{IfKind, ServiceDaemon, ServiceEvent, ServiceInfo};
use rustls::{
    pki_types::PrivatePkcs8KeyDer, server::WebPkiClientVerifier, ClientConfig, ClientConnection,
    RootCertStore, ServerConfig, ServerConnection, StreamOwned,
};
use std::{
    io::{Read, Write},
    net::{IpAddr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

const SERVICE: &str = "_hmck-connect._tcp.local.";
const OFFLINE: &str = "设备离线或连接失败，请检查设备互联和源端会话服务";
const REQUEST: &str = "POST /v1/notes HTTP/1.1\r\nHost: connect.local";
const NAME_REQUEST: &str = "POST /v1/device-name HTTP/1.1\r\nHost: connect.local";
const RESPONSE: &str = "HTTP/1.1 200 OK";
pub type Handle = Arc<dyn Fn(&str, &str, Value) -> Result<Value> + Send + Sync>;

fn socket(s: TcpStream) -> Result<TcpStream> {
    s.set_nonblocking(false).map_err(err)?;
    s.set_nodelay(true).map_err(err)?;
    s.set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    s.set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    Ok(s)
}
fn dial(local: Ipv4Addr, addr: SocketAddrV4) -> Result<TcpStream> {
    if !permitted(local, *addr.ip()) {
        return Err("目标设备不在选定的本地子网".into());
    }
    socket(TcpStream::connect_timeout(&addr.into(), Duration::from_secs(2)).map_err(|_| OFFLINE)?)
}
fn send(w: &mut impl Write, header: &str, v: &Value) -> Result<()> {
    let body = serde_json::to_vec(v).map_err(err)?;
    write!(w,"{header}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",body.len()).map_err(err)?;
    w.write_all(&body).map_err(err)?;
    w.flush().map_err(err)
}
fn receive(r: &mut impl Read, header: &str, max: usize) -> Result<Value> {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        if bytes.len() > 512 {
            return Err("请求头过长".into());
        }
        let mut b = [0];
        r.read_exact(&mut b).map_err(err)?;
        bytes.push(b[0])
    }
    let prefix = format!(
        "{header}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: "
    );
    let size = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|s| s.strip_prefix(&prefix))
        .and_then(|s| s.trim().parse::<usize>().ok())
        .filter(|n| *n <= max)
        .ok_or("数据格式或大小不正确")?;
    let mut body = vec![0; size];
    r.read_exact(&mut body).map_err(|_| OFFLINE)?;
    serde_json::from_slice(&body).map_err(|_| "数据无效".into())
}
pub(super) fn pair(dir: &Path, addr: SocketAddrV4) -> Result<()> {
    let c = read(dir)?;
    let local = c.address()?;
    require_ready(dir, local)?;
    if local == addr {
        return Err("请输入另一台设备显示的地址".into());
    }
    let mut stream = dial(*local.ip(), addr).map_err(|e| {
        if e == OFFLINE {
            format!(
                "无法连接 {addr}，请确认对方已允许配对、地址和端口正确，且两台设备能在局域网内互访"
            )
        } else {
            e
        }
    })?;
    send(&mut stream, "CONNECT-PAIR/1", &json!(c.me()?))?;
    let public: Public = serde_json::from_value(
        receive(&mut stream, "CONNECT-PAIR/1", 10000).map_err(|_| "请先在另一台设备上允许配对")?,
    )
    .map_err(err)?;
    mutate(dir, |c| {
        if c.address()? != local {
            return Err("本机网络已变化".into());
        }
        c.stage(public, *addr.ip())
    })
}
fn incoming(dir: &Path, mut stream: TcpStream, ip: Ipv4Addr) -> Result<()> {
    if read(dir)?.open_until <= now() {
        return Err("配对未开启".into());
    }
    let public: Public =
        serde_json::from_value(receive(&mut stream, "CONNECT-PAIR/1", 10000)?).map_err(err)?;
    let me = mutate(dir, |c| {
        require_ready(dir, c.address()?)?;
        if c.open_until <= now() || !permitted(*c.address()?.ip(), ip) {
            return Err("配对已过期".into());
        }
        c.stage(public, ip)?;
        Ok(c.me()?.clone())
    })?;
    send(&mut stream, "CONNECT-PAIR/1", &json!(me))
}
// The pairing port accepts the original pairing preamble or a TLS handshake.
// Only a verified connection can exchange names, even while pairing is open.
fn device_connection(
    dir: &Path,
    stream: TcpStream,
    ip: Ipv4Addr,
    attempts: &AtomicUsize,
) -> Result<()> {
    let mut first = [0];
    if stream.peek(&mut first).map_err(err)? != 1 {
        return Err(OFFLINE.into());
    }
    match first[0] {
        b'C' => incoming(dir, stream, ip),
        0x16 => {
            serve(dir, stream, None)?;
            // Authenticated name exchanges do not consume the pairing quota.
            attempts.fetch_sub(1, Ordering::Relaxed);
            Ok(())
        }
        _ => Err("无法识别设备请求".into()),
    }
}
fn serve(dir: &Path, s: TcpStream, handle: Option<&Handle>) -> Result<()> {
    let c = read(dir)?;
    if c.peers.is_empty() {
        return Err("无已配对设备".into());
    }
    let mut roots = RootCertStore::empty();
    for p in &c.peers {
        roots.add(p.public.cert.clone().into()).map_err(err)?
    }
    let verifier = WebPkiClientVerifier::builder_with_provider(
        Arc::new(roots),
        Arc::new(rustls::crypto::ring::default_provider()),
    )
    .build()
    .map_err(err)?;
    let config =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(err)?
            .with_client_cert_verifier(verifier)
            .with_single_cert(
                vec![c.me()?.cert.clone().into()],
                PrivatePkcs8KeyDer::from(c.key.clone()).into(),
            )
            .map_err(err)?;
    let mut tls = StreamOwned::new(ServerConnection::new(Arc::new(config)).map_err(err)?, s);
    let msg = match handle {
        Some(_) => receive(&mut tls, REQUEST, 7 * 1024 * 1024)?,
        None => receive(&mut tls, NAME_REQUEST, 512)?,
    };
    let id = hash(
        tls.conn
            .peer_certificates()
            .and_then(|v| v.first())
            .ok_or("未认证")?
            .as_ref(),
    );
    let peer = c.peer(&id)?;
    let latest = read(dir)?;
    if latest.address()? != c.address()? || latest.peer(&id)?.epoch != peer.epoch {
        return Err("配对已变化".into());
    }
    let reply = match handle {
        Some(handle) => match handle(&id, &peer.epoch, msg) {
            Ok(value) => json!({"value":value}),
            Err(error) => json!({"error":error}),
        },
        None => names::remember(dir, &c, peer, &msg)?,
    };
    send(&mut tls, RESPONSE, &reply)?;
    tls.conn.send_close_notify();
    let _ = tls.flush();
    Ok(())
}
pub fn request(dir: &Path, id: &str, msg: &Value) -> Result<Value> {
    exchange(dir, id, Request::Note(msg))
}
pub(super) fn sync_name(dir: &Path, id: &str, epoch: &str) -> Result<()> {
    exchange(dir, id, Request::Name(epoch)).map(|_| ())
}
enum Request<'a> {
    Note(&'a Value),
    Name(&'a str),
}
fn exchange(dir: &Path, id: &str, request: Request<'_>) -> Result<Value> {
    let c = read(dir)?;
    let local = c.address()?;
    let p = c.peer(id)?;
    if matches!(request, Request::Name(epoch) if epoch != p.epoch) {
        return Err("配对已变化".into());
    }
    let mut roots = RootCertStore::empty();
    roots.add(p.public.cert.clone().into()).map_err(err)?;
    let config =
        ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(err)?
            .with_root_certificates(roots)
            .with_client_auth_cert(
                vec![c.me()?.cert.clone().into()],
                PrivatePkcs8KeyDer::from(c.key.clone()).into(),
            )
            .map_err(err)?;
    let known = SocketAddrV4::new(p.ip, p.public.port);
    let found = nearby(dir)
        .into_iter()
        .find(|n| n["tag"] == id[..16])
        .and_then(|n| endpoint(n["address"].as_str()?).ok());
    let mut endpoints = vec![known];
    if let Some(a) = found.filter(|a| *a != known) {
        endpoints.push(a)
    }
    let config = Arc::new(config);
    for addr in endpoints {
        let endpoint = match request {
            Request::Note(_) => notes_addr(addr),
            Request::Name(_) => addr,
        };
        let Ok(stream) = dial(*local.ip(), endpoint) else {
            continue;
        };
        let conn = ClientConnection::new(config.clone(), "connect.local".try_into().map_err(err)?)
            .map_err(err)?;
        let mut tls = StreamOwned::new(conn, stream);
        if tls.conn.complete_io(&mut tls.sock).is_err()
            || tls
                .conn
                .peer_certificates()
                .and_then(|v| v.first())
                .map(|cert| hash(cert.as_ref()))
                .as_deref()
                != Some(id)
        {
            continue;
        }
        let msg = match request {
            Request::Name(epoch) => {
                let latest = read(dir)?;
                if latest.address()? != local || latest.peer(id)?.epoch != epoch {
                    return Err("配对已变化".into());
                }
                send(&mut tls, NAME_REQUEST, &json!(latest.me()?.name))?;
                let name = receive(&mut tls, RESPONSE, 512)?;
                return names::remember(dir, &c, p, &name);
            }
            Request::Note(msg) => msg,
        };
        if addr != known {
            let _ = mutate(dir, |c| {
                if let Some(q) = c.peers.iter_mut().find(|q| q.epoch == p.epoch) {
                    q.ip = *addr.ip();
                    q.public.port = addr.port()
                }
                Ok(())
            });
        }
        // Never replay after the request has reached the wire.
        send(&mut tls, REQUEST, msg).map_err(|_| "操作结果待确认，请重新加载")?;
        let res = receive(&mut tls, RESPONSE, 16 * 1024 * 1024)
            .map_err(|_| "连接中断，操作结果待确认，请重新加载")?;
        if let Some(e) = res["error"].as_str() {
            return Err(match e {
                "只读笔记"
                | "笔记已在其他窗口修改，请保留草稿并重新加载"
                | "待办已变化，请刷新"
                | "单篇笔记不能超过 1 MB"
                | "共享已取消或无权访问" => e,
                _ => "源设备无法完成此次笔记操作",
            }
            .into());
        }
        return res.get("value").cloned().ok_or("远端响应无效".into());
    }
    Err(OFFLINE.into())
}

fn discover(
    addr: SocketAddrV4,
    tag: &str,
) -> Result<(ServiceDaemon, mdns_sd::Receiver<ServiceEvent>)> {
    let daemon = ServiceDaemon::new().map_err(err)?;
    daemon.disable_interface(IfKind::All).map_err(err)?;
    daemon
        .enable_interface(IfKind::Addr(IpAddr::V4(*addr.ip())))
        .map_err(err)?;
    let info = ServiceInfo::new(
        SERVICE,
        tag,
        &format!("{tag}.local."),
        IpAddr::V4(*addr.ip()),
        addr.port(),
        None,
    )
    .map_err(err)?;
    daemon.register(info).map_err(err)?;
    let events = daemon.browse(SERVICE).map_err(err)?;
    Ok((daemon, events))
}
fn cache(dir: &Path, key: &str, v: Value) {
    let path = dir.join(key);
    if let Ok(bytes) = serde_json::to_vec(&v) {
        if fs::write(path.with_extension("tmp"), bytes).is_ok() {
            let _ = fs::rename(path.with_extension("tmp"), path);
        }
    }
}
pub(super) fn nearby(dir: &Path) -> Vec<Value> {
    let Ok(bytes) = fs::read(dir.join("nearby.json")) else {
        return vec![];
    };
    serde_json::from_slice::<Vec<Value>>(&bytes)
        .unwrap_or_default()
        .into_iter()
        .filter(|n| n["expires"].as_u64().unwrap_or(0) > now())
        .collect()
}
fn notes_addr(addr: SocketAddrV4) -> SocketAddrV4 {
    SocketAddrV4::new(*addr.ip(), addr.port() + 1)
}

// Try a pair on the selected interface only. The actual listeners still need
// to report success, since a port can be taken after this check.
pub(super) fn free_pair(current: SocketAddrV4) -> Result<u16> {
    let mut random = [0; 24];
    SystemRandom::new().fill(&mut random).map_err(err)?;
    let ports = std::iter::once(34760).chain(
        random
            .chunks_exact(2)
            .map(|p| 20000 + u16::from_be_bytes([p[0], p[1]]) % 24000),
    );
    for port in ports.filter(|port| port.abs_diff(current.port()) > 1) {
        let addr = SocketAddrV4::new(*current.ip(), port);
        if let Ok(_first) = TcpListener::bind(addr) {
            if TcpListener::bind(notes_addr(addr)).is_ok() {
                return Ok(port);
            }
        }
    }
    Err("未找到连续的可用端口，请检查本机地址或手动指定端口".into())
}

fn bind_error(addr: SocketAddrV4, e: &std::io::Error) -> String {
    use std::io::ErrorKind::*;
    let reason = match e.kind() {
        AddrInUse => "端口被占用或保留",
        AddrNotAvailable => "本机地址已变化，请重新选择",
        PermissionDenied => "系统拒绝使用此端口",
        _ => "请检查本机地址和端口",
    };
    let code = e
        .raw_os_error()
        .map(|n| format!("（系统错误 {n}）"))
        .unwrap_or_default();
    format!("无法监听 {addr}，{reason}{code}")
}

fn service(dir: &Path, name: &str, addr: SocketAddrV4) -> (bool, Option<String>) {
    let error = fs::read_to_string(dir.join(format!("{name}.error"))).ok();
    let expected = addr.to_string();
    if let Some(msg) = error
        .as_ref()
        .filter(|s| s.starts_with(&format!("无法监听 {expected}，")))
    {
        return (false, Some(msg.clone()));
    }
    // A stale marker alone must not report readiness after a worker exits.
    let live = fs::OpenOptions::new()
        .write(true)
        .open(dir.join(format!("{name}.lock")))
        .is_ok_and(|file| matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock)));
    if !live {
        return (false, None);
    }
    let ready = match fs::read_to_string(dir.join(format!("{name}.ready"))) {
        Ok(bound) => bound == expected,
        // Sessions 2.3.0 may own the shared lock without writing a marker.
        Err(e) => {
            e.kind() == std::io::ErrorKind::NotFound
                && error.as_ref().is_none_or(|s| !s.starts_with("无法监听"))
        }
    };
    (ready, error.filter(|s| ready && s.starts_with("自动发现")))
}

#[derive(Default)]
pub(super) struct Status {
    pub ready: bool,
    pub notes_ready: bool,
    pub conflict: bool,
    pub warning: String,
}
pub(super) fn status(dir: &Path, addr: SocketAddrV4) -> Status {
    let (pair, pair_error) = service(dir, "pair", addr);
    let (notes_ready, notes_error) = service(dir, "notes", notes_addr(addr));
    let conflict = (!pair && pair_error.is_some()) || notes_error.is_some();
    // Discovery is optional; a user can still pair by typing the address.
    let warning = if pair {
        notes_error.or(pair_error)
    } else {
        pair_error.or(notes_error)
    }
    .unwrap_or_default();
    Status {
        ready: pair && !conflict,
        notes_ready,
        conflict,
        warning,
    }
}
pub(super) fn require_ready(dir: &Path, addr: SocketAddrV4) -> Result<()> {
    let s = status(dir, addr);
    if s.ready {
        Ok(())
    } else if !s.warning.is_empty() {
        Err(s.warning)
    } else {
        Err("本机配对服务尚未就绪，请稍后重试".into())
    }
}

fn failed(dir: &Path, c: &Config, addr: SocketAddrV4, e: &std::io::Error, diagnostic: &Path) {
    let message = bind_error(addr, e);
    if fs::read_to_string(diagnostic).ok().as_ref() != Some(&message) {
        let _ = fs::write(diagnostic, message);
    }
    let Ok(base) = c.address() else { return };
    let fallback = base.port() == PORT
        && c.peers.is_empty()
        && matches!(
            e.kind(),
            std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
        );
    if fallback || c.open_until != 0 || c.pending.is_some() {
        let _ = mutate(dir, |current| {
            if current.address()? != base {
                return Err("设置已更新".into());
            }
            current.open_until = 0;
            current.pending = None;
            if fallback && current.peers.is_empty() {
                if let Ok(port) = free_pair(base) {
                    current.change_port(port)?;
                }
            }
            Ok(())
        });
    }
}
pub fn start(dir: PathBuf, handle: Option<Handle>) {
    thread::spawn(move || {
        let name = if handle.is_some() { "notes" } else { "pair" };
        let diagnostic = dir.join(format!("{name}.error"));
        loop {
            thread::sleep(Duration::from_millis(500));
            let Ok(c) = read(&dir) else { continue };
            let Ok(mut addr) = c.address() else { continue };
            // HD and standalone Sessions can share a profile. Elect one listener per service.
            let Ok(lock) = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(false)
                .open(dir.join(format!("{name}.lock")))
            else {
                continue;
            };
            if lock.try_lock().is_err() {
                continue;
            }
            if handle.is_some() {
                addr.set_port(addr.port() + 1)
            }
            let marker = dir.join(format!("{name}.ready"));
            if !fs::metadata(&marker).is_ok_and(|file| file.len() == 0) {
                let _ = fs::write(&marker, "");
            }
            let listener = match TcpListener::bind(addr).and_then(|l| {
                l.set_nonblocking(true)?;
                Ok(l)
            }) {
                Ok(listener) => listener,
                Err(e) => {
                    failed(&dir, &c, addr, &e, &diagnostic);
                    continue;
                }
            };
            let _ = fs::remove_file(&diagnostic);
            let _ = fs::write(&marker, addr.to_string());
            let tag = &c.me().unwrap().id()[..16];
            let discovery = if handle.is_none() && !addr.ip().is_loopback() {
                discover(addr, tag)
                    .map_err(|_| fs::write(&diagnostic, "自动发现不可用，请手动输入地址"))
                    .ok()
            } else {
                None
            };
            let active = Arc::new(AtomicUsize::new(0));
            let mut devices = Vec::<Value>::new();
            let mut window = now();
            let mut attempts = Arc::new(AtomicUsize::new(0));
            let mut names = names::SyncNames::default();
            while let Ok(current) = read(&dir) {
                if current.address().ok() != c.address().ok() {
                    break;
                }
                if handle.is_none() {
                    names.poll(&dir, &current);
                }
                if let Some((_, events)) = &discovery {
                    for event in events.try_iter().take(32) {
                        if let ServiceEvent::ServiceResolved(info) = event {
                            let key = info.get_fullname().split('.').next().unwrap_or("");
                            if key == tag
                                || key.len() != 16
                                || !key.bytes().all(|b| b.is_ascii_hexdigit())
                            {
                                continue;
                            }
                            for ip in info
                                .get_addresses_v4()
                                .into_iter()
                                .filter(|ip| permitted(*addr.ip(), *ip))
                            {
                                devices.retain(|n| {
                                    n["tag"] != key && n["expires"].as_u64().unwrap_or(0) > now()
                                });
                                devices.truncate(63);
                                devices.push(json!({"tag":key,"address":SocketAddrV4::new(ip,info.get_port()).to_string(),"expires":now()+150}));
                                cache(&dir, "nearby.json", json!(devices));
                            }
                        }
                    }
                }
                if let Ok((stream, peer)) = listener.accept() {
                    let IpAddr::V4(ip) = peer.ip() else { continue };
                    if now() > window + 60 {
                        attempts = Arc::new(AtomicUsize::new(0));
                        window = now()
                    }
                    if !permitted(*addr.ip(), ip) || active.load(Ordering::Relaxed) >= 8 {
                        continue;
                    }
                    if handle.is_none() {
                        if attempts.load(Ordering::Relaxed) >= 12 {
                            continue;
                        }
                        attempts.fetch_add(1, Ordering::Relaxed);
                    }
                    let Ok(stream) = socket(stream) else { continue };
                    let count = active.clone();
                    count.fetch_add(1, Ordering::Relaxed);
                    let dir = dir.clone();
                    let h = handle.clone();
                    let attempts = attempts.clone();
                    thread::spawn(move || {
                        let _ = match h {
                            Some(f) => serve(&dir, stream, Some(&f)),
                            None => device_connection(&dir, stream, ip, &attempts),
                        };
                        count.fetch_sub(1, Ordering::Relaxed);
                    });
                } else {
                    thread::sleep(Duration::from_millis(125))
                }
            }
            let _ = fs::remove_file(&marker);
            if let Some((daemon, _)) = discovery {
                let _ = daemon.shutdown();
                cache(&dir, "nearby.json", json!([]));
            }
        }
    });
}
