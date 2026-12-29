//! The device registry is shared by Connect and standalone tools in the same profile.
//! Pairing exchanges public identities. Both users must compare fingerprints.
//! Subsequent name changes require the same mutual authentication as notes.
mod names;
mod network;
pub use network::{request, start};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    net::{Ipv4Addr, SocketAddrV4},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
pub type Result<T> = std::result::Result<T, String>;
const PORT: u16 = 45760;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|v| format!("{v:02x}")).collect()
}
pub fn random_id() -> Result<String> {
    let mut buf = [0; 16];
    SystemRandom::new().fill(&mut buf).map_err(err)?;
    Ok(hex(&buf))
}
fn hash(data: &[u8]) -> String {
    hex(digest::digest(&digest::SHA256, data).as_ref())
}
#[derive(Serialize, Deserialize, Clone)]
struct Public {
    name: String,
    cert: Vec<u8>,
    port: u16,
}
impl Public {
    fn id(&self) -> String {
        hash(&self.cert)
    }
    fn check(&self) -> Result<()> {
        if self.cert.len() > 2048
            || self.cert.len() < 100
            || !valid_name(&self.name)
            || !(1024..65535).contains(&self.port)
        {
            return Err("设备资料无效".into());
        }
        let mut store = rustls::RootCertStore::empty();
        store.add(self.cert.clone().into()).map_err(err)
    }
}
fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 40 && !name.chars().any(char::is_control)
}
#[derive(Serialize, Deserialize, Clone)]
struct Peer {
    public: Public,
    ip: Ipv4Addr,
    epoch: String,
}
#[derive(Serialize, Deserialize)]
struct Pending {
    peer: Peer,
    until: u64,
}
#[derive(Default, Serialize, Deserialize)]
struct Config {
    local: Option<Public>,
    key: Vec<u8>,
    bind: Option<Ipv4Addr>,
    #[serde(default)]
    previous_port: Option<u16>,
    peers: Vec<Peer>,
    open_until: u64,
    pending: Option<Pending>,
}
impl Config {
    fn me(&self) -> Result<&Public> {
        self.local.as_ref().ok_or_else(|| "请先开启设备互联".into())
    }
    fn address(&self) -> Result<SocketAddrV4> {
        Ok(SocketAddrV4::new(
            self.bind.ok_or("设备互联未开启")?,
            self.me()?.port,
        ))
    }
    fn change_port(&mut self, port: u16) -> Result<()> {
        let old = self.address()?;
        self.previous_port = Some(old.port());
        self.local.as_mut().ok_or("请先开启设备互联")?.port = port;
        self.open_until = 0;
        self.pending = None;
        Ok(())
    }
    fn peer(&self, id: &str) -> Result<&Peer> {
        self.peers
            .iter()
            .find(|p| p.public.id() == id)
            .ok_or("设备未配对或已移除".into())
    }
    fn stage(&mut self, public: Public, ip: Ipv4Addr) -> Result<()> {
        public.check()?;
        if self.me()?.id() == public.id() || self.peer(&public.id()).is_ok() {
            return Err("不能重复配对".into());
        }
        if self.pending.as_ref().is_some_and(|p| p.until > now()) {
            return Err("请先处理当前配对".into());
        }
        self.pending = Some(Pending {
            peer: Peer {
                public,
                ip,
                epoch: random_id()?,
            },
            until: now() + 120,
        });
        self.open_until = 0;
        Ok(())
    }
    fn code(&self, p: &Pending) -> Result<String> {
        let mut ids = [self.me()?.id(), p.peer.public.id()];
        ids.sort();
        let h = hash(ids.concat().as_bytes()).to_uppercase();
        Ok(format!(
            "{} {} {} {}",
            &h[..4],
            &h[4..8],
            &h[8..12],
            &h[12..16]
        ))
    }
}
fn read(dir: &Path) -> Result<Config> {
    match fs::read(dir.join("devices.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "设备配置损坏，已停止访问".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(err(e)),
    }
}
fn mutate<T>(dir: &Path, f: impl FnOnce(&mut Config) -> Result<T>) -> Result<T> {
    fs::create_dir_all(dir).map_err(err)?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("devices.lock"))
        .map_err(err)?;
    lock.lock().map_err(err)?;
    let mut c = read(dir)?;
    let out = f(&mut c)?;
    let tmp = dir.join("devices.tmp");
    fs::write(&tmp, serde_json::to_vec(&c).map_err(err)?).map_err(err)?;
    fs::rename(tmp, dir.join("devices.json")).map_err(err)?;
    Ok(out)
}
pub fn epoch(dir: &Path, id: &str) -> Result<String> {
    Ok(read(dir)?.peer(id)?.epoch.clone())
}
/// The public device ID stays stable across name and network changes.
pub fn local_id(dir: &Path) -> Result<Option<String>> {
    Ok(read(dir)?.local.map(|p| p.id()))
}
/// A lightweight local read for open device pickers. No network or notebook access.
pub fn peer_names(dir: &Path) -> Result<Value> {
    Ok(Value::Array(
        read(dir)?
            .peers
            .iter()
            .map(|p| json!({"id":p.public.id(),"name":p.public.name}))
            .collect(),
    ))
}
fn interfaces() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(v)
                if v.ip.is_private() || v.ip.is_loopback() || v.ip.is_link_local() =>
            {
                Some((v.ip, v.netmask))
            }
            _ => None,
        })
        .collect()
}
fn permitted(local: Ipv4Addr, other: Ipv4Addr) -> bool {
    if local.is_loopback() {
        return other == local;
    }
    (other.is_private() || other.is_link_local())
        && interfaces().into_iter().any(|(ip, mask)| {
            ip == local
                && mask != Ipv4Addr::UNSPECIFIED
                && (u32::from(ip) & u32::from(mask)) == (u32::from(other) & u32::from(mask))
        })
}
fn endpoint(s: &str) -> Result<SocketAddrV4> {
    let addr = s
        .parse::<SocketAddrV4>()
        .or_else(|_| s.parse().map(|ip| SocketAddrV4::new(ip, PORT)))
        .map_err(|_| "请输入设备的 IPv4 地址和端口")?;
    if !(1024..65535).contains(&addr.port()) {
        return Err("端口无效".into());
    }
    Ok(addr)
}
pub fn manage(dir: &Path, action: &str, data: &Value) -> Result<Value> {
    let field = |k: &str| data[k].as_str().unwrap_or("").trim();
    match action {
        "status" => {}
        "enable" => {
            let name = field("name");
            let addr = endpoint(field("address"))?;
            if !valid_name(name) || !interfaces().iter().any(|(ip, _)| ip == addr.ip()) {
                return Err("请选择本机专用网络地址并填写设备名称".into());
            }
            mutate(dir, |c| {
                if c.local.is_none() {
                    let identity = rcgen::generate_simple_self_signed(vec!["connect.local".into()])
                        .map_err(err)?;
                    c.key = identity.key_pair.serialize_der();
                    c.local = Some(Public {
                        name: name.into(),
                        port: addr.port(),
                        cert: identity.cert.der().to_vec(),
                    });
                }
                let me = c.local.as_mut().unwrap();
                me.name = name.into();
                me.port = addr.port();
                c.previous_port = None;
                c.bind = Some(*addr.ip());
                c.pending = None;
                c.open_until = 0;
                Ok(())
            })?;
        }
        "free-port" => mutate(dir, |c| {
            let addr = c.address()?;
            if addr != endpoint(field("address"))? {
                return Err("本机地址已变化，请刷新后重试".into());
            }
            c.change_port(network::free_pair(addr)?)
        })?,
        "disable" => mutate(dir, |c| {
            c.bind = None;
            c.pending = None;
            c.open_until = 0;
            Ok(())
        })?,
        "open" => mutate(dir, |c| {
            network::require_ready(dir, c.address()?)?;
            c.pending = None;
            c.open_until = now() + 120;
            Ok(())
        })?,
        "cancel" => mutate(dir, |c| {
            c.pending = None;
            c.open_until = 0;
            Ok(())
        })?,
        "pair" => network::pair(dir, endpoint(field("address"))?)?,
        "confirm" => mutate(dir, |c| {
            c.address()?;
            let p = c.pending.take().ok_or("暂无配对请求")?;
            if p.until <= now() || p.peer.public.id() != field("id") || c.code(&p)? != field("code")
            {
                return Err("配对请求已更改或过期".into());
            }
            c.peers.push(p.peer);
            Ok(())
        })?,
        "remove" => mutate(dir, |c| {
            c.peers.retain(|p| p.public.id() != field("id"));
            Ok(())
        })?,
        "address" => mutate(dir, |c| {
            let addr = endpoint(field("address"))?;
            if !permitted(*c.address()?.ip(), *addr.ip()) {
                return Err("请选择同一子网的地址".into());
            }
            let peer = c
                .peers
                .iter_mut()
                .find(|p| p.public.id() == field("id"))
                .ok_or("设备未关联")?;
            peer.ip = *addr.ip();
            peer.public.port = addr.port();
            Ok(())
        })?,
        _ => return Err("设备操作无效".into()),
    }
    let c = read(dir)?;
    let pending = if let Some(p) = c.pending.as_ref().filter(|p| p.until > now()) {
        json!({"name":p.peer.public.name,"id":p.peer.public.id(),"code":c.code(p)?,"seconds":p.until.saturating_sub(now())})
    } else {
        Value::Null
    };
    let peers:Vec<_>=c.peers.iter().map(|p|json!({"name":p.public.name,"id":p.public.id(),"address":SocketAddrV4::new(p.ip,p.public.port).to_string()})).collect();
    let addresses: Vec<_> = interfaces().into_iter().map(|(ip, _)| ip).collect();
    let address = c.address().ok();
    let status = address.map(|a| network::status(dir, a)).unwrap_or_default();
    Ok(json!({
        "enabled": c.bind.is_some(), "addresses": addresses,
        "address": address.map(|a|a.to_string()), "previousPort":c.previous_port,
        "name": c.local.as_ref().map(|m|&m.name), "peers":peers,
        "pending":pending, "seconds": if status.ready {c.open_until.saturating_sub(now())} else {0},
        "nearby":network::nearby(dir), "warning":status.warning,
        "ready":status.ready, "notesReady":status.notes_ready,"listenFailed":status.conflict,
    }))
}
