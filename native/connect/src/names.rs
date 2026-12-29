//! Only the elected pairing listener schedules exchanges. No periodic network
//! polling once synchronized, and no dependency on Sessions or mDNS.
use super::*;
use std::{
    collections::HashMap,
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

// The authenticated certificate selects the record. A name cannot select a
// peer, change its address or restore a previous pairing's permissions.
pub(super) fn remember(dir: &Path, snapshot: &Config, peer: &Peer, value: &Value) -> Result<Value> {
    let name = value
        .as_str()
        .filter(|n| valid_name(n) && n.trim() == *n)
        .ok_or("设备名称无效")?;
    let id = peer.public.id();
    let validate = |c: &Config| -> Result<()> {
        let p = c.peer(&id)?;
        if c.address()? != snapshot.address()? || p.epoch != peer.epoch {
            return Err("配对已变化".into());
        }
        // A crossing exchange may already have delivered a more recent name.
        // Retry from a fresh snapshot rather than overwriting that update.
        if p.public.name != peer.public.name && p.public.name != name {
            return Err("设备名称已变化".into());
        }
        Ok(())
    };
    let current = read(dir)?;
    validate(&current)?;
    if current.peer(&id)?.public.name == name {
        return Ok(json!(current.me()?.name));
    }
    mutate(dir, |c| {
        validate(c)?;
        let p = c
            .peers
            .iter_mut()
            .find(|p| p.epoch == peer.epoch && p.public.id() == id)
            .ok_or("配对已变化")?;
        p.public.name = name.into();
        Ok(json!(c.me()?.name))
    })
}

struct Job {
    name: String,
    address: SocketAddrV4,
    running: Option<JoinHandle<bool>>,
    retry: Option<Instant>,
    delay: Duration,
}

#[derive(Default)]
pub(super) struct SyncNames(HashMap<String, Job>);

impl SyncNames {
    pub(super) fn poll(&mut self, dir: &Path, c: &Config) {
        let Ok(me) = c.me() else { return };
        let now = Instant::now();
        self.0
            .retain(|epoch, _| c.peers.iter().any(|p| &p.epoch == epoch));
        let mut active = self.0.values().filter(|j| j.running.is_some()).count();
        for peer in &c.peers {
            let address = SocketAddrV4::new(peer.ip, peer.public.port);
            let job = self.0.entry(peer.epoch.clone()).or_insert_with(|| Job {
                name: String::new(),
                address,
                running: None,
                retry: None,
                delay: Duration::from_secs(2),
            });
            if let Some(task) = &job.running {
                if !task.is_finished() {
                    continue;
                }
                active -= 1;
                if job.running.take().unwrap().join().unwrap_or(false) {
                    job.retry = None;
                } else {
                    job.retry = Some(now + job.delay);
                    job.delay = (job.delay * 2).min(Duration::from_secs(60));
                }
            }
            // Coalesce rapid changes and never block the accept loop on offline devices.
            let changed = job.name != me.name || job.address != address;
            if active >= 4 || (!changed && job.retry.is_none_or(|t| t > now)) {
                continue;
            }
            if changed {
                job.name.clone_from(&me.name);
                job.address = address;
                job.delay = Duration::from_secs(2);
            }
            let (dir, id, epoch) = (dir.to_owned(), peer.public.id(), peer.epoch.clone());
            job.running = Some(thread::spawn(move || {
                network::sync_name(&dir, &id, &epoch).is_ok()
            }));
            active += 1;
        }
    }
}
