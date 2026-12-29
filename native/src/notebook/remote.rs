//! Local sessions store only references. Never pass arbitrary notebook IPC, paths,
//! metadata or session identities to the peer.
use super::*;
use harness_connect_transport as connect;
use std::sync::Arc;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Reference {
    peer: String,
    epoch: String,
    share: String,
}
// This identifier is for recognition only. Neither the private owner key nor
// the access grant is used as the public label. Never route writes by linkId.
fn link_id(origin: &str, owner: &str) -> String {
    sha256_hex(format!("harness-note-v1:{origin}:{owner}").as_bytes())
}

fn public_id(doc: &Value) -> Option<String> {
    doc["linkId"]
        .as_str()
        .filter(|v| is_hex64(v))
        .map(String::from)
}

#[derive(Clone, Serialize, Deserialize)]
struct Member {
    provider: String,
    id: String,
}
impl Member {
    fn from_session(session: &Value) -> Result<Self> {
        let i = extract_identity(session)?;
        Ok(Self {
            provider: i.provider,
            id: i.id,
        })
    }
    fn identity(&self) -> Value {
        identity_json(&self.provider, &self.id, "", "")
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Binding {
    // Keep old peer/epoch/share fields at the top level for downgrade support.
    #[serde(flatten)]
    target: Reference,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    member: Option<Member>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    link_id: Option<String>,
}
impl Reference {
    fn key(&self) -> String {
        format!("remote:{}:{}", self.peer, self.share)
    }
}
#[derive(Serialize, Deserialize)]
struct Grant {
    target: Reference,
    owner: String,
    provider: String,
    id: String,
    title: String,
    writable: bool,
}
impl Grant {
    fn public(&self, origin: &str) -> Value {
        json!({"share":self.target.share,"title":self.title,"writable":self.writable,
            "linkId":link_id(origin, &self.owner)})
    }
    fn applies(&self, peer: &str, epoch: &str) -> bool {
        self.target.peer == peer && self.target.epoch == epoch
    }
}
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Registry {
    bindings: HashMap<String, Binding>,
    grants: Vec<Grant>,
}
impl Registry {
    pub(super) fn bound(&self, key: &str) -> bool {
        self.bindings.contains_key(key)
    }
    pub(super) fn shared(&self, owner: &str) -> bool {
        self.grants.iter().any(|g| g.owner == owner)
    }
    fn members(&self, target: &Reference) -> Vec<Value> {
        let mut members: Vec<_> = self
            .bindings
            .iter()
            .filter_map(|(k, b)| {
                let m = b.member.as_ref()?;
                (b.target == *target && session_key(&m.provider, &m.id).ok().as_ref() == Some(k))
                    .then(|| (k, m.identity()))
            })
            .collect();
        members.sort_by_key(|(k, _)| *k);
        members.into_iter().map(|(_, m)| m).collect()
    }
}
pub(super) fn key(session: &Value) -> Result<String> {
    let i = extract_identity(session)?;
    session_key(&i.provider, &i.id)
}
fn field<'a>(data: &'a Value, name: &str) -> Result<&'a str> {
    data[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少设备或笔记标识".into())
}
impl Notebook {
    // Private notebooks also have a marker before Connect is installed.
    // A configured device keeps its public identity when offline or disabled.
    fn origin(&self) -> String {
        self.device_dir()
            .and_then(|dir| connect::local_id(&dir))
            .ok()
            .flatten()
            .unwrap_or_default()
    }
    pub(super) fn mark_local(&self, doc: &mut Value, reg: &Registry) {
        if let Some(owner) = doc["noteId"].as_str() {
            let shared = reg.shared(owner);
            doc["linkId"] = json!(link_id(&self.origin(), owner));
            if shared {
                doc["shared"] = json!(true);
            }
        }
    }
    fn device_dir(&self) -> Result<PathBuf> {
        Ok(self
            .root
            .parent()
            .and_then(Path::parent)
            .ok_or("未指定互联配置目录")?
            .join("harness-connect"))
    }
    pub fn start_connect(&self) -> Result<()> {
        let dir = self.device_dir()?;
        connect::start(dir.clone(), None);
        let source = Self {
            root: self.root.clone(),
        };
        connect::start(
            dir,
            Some(Arc::new(move |peer, epoch, data| {
                source
                    .serve(peer, epoch, &data)
                    .map_err(|e| match e.as_str() {
                        "只读笔记"
                        | "笔记已在其他窗口修改，请保留草稿并重新加载"
                        | "待办已变化，请刷新"
                        | "单篇笔记不能超过 1 MB"
                        | "共享已取消或无权访问" => e,
                        _ => "源设备无法完成此次笔记操作".into(),
                    })
            })),
        );
        Ok(())
    }
    pub(super) fn registry(&self) -> Result<Registry> {
        let raw = read_text_opt(&self.root.join("remote.json"), 4 * LIMIT)?;
        if raw.is_empty() {
            Ok(Registry::default())
        } else {
            serde_json::from_str(&raw).map_err(|_| "远程关联文件损坏，请检查备份".into())
        }
    }
    fn persist(&self, reg: &Registry) -> Result<()> {
        let bytes = serde_json::to_vec(reg).map_err(|e| e.to_string())?;
        if bytes.len() > 4 * LIMIT {
            return Err("关联数量已达上限".into());
        }
        atomic_bytes(&self.root.join("remote.json"), &bytes)
    }
    // No LAN access, indexing of remote text or extra copies on startup.
    fn linked_list(&self, args: &[Value]) -> Result<Value> {
        let mut rows = self.local(args)?;
        let reg = self.registry()?;
        let origin = self.origin();
        let list = rows.as_array_mut().ok_or("笔记列表无效")?;
        let shared: HashSet<_> = reg.grants.iter().map(|g| g.owner.as_str()).collect();
        for row in list.iter_mut() {
            if let Some(owner) = row["noteId"].as_str() {
                let is_shared = shared.contains(owner);
                row["linkId"] = json!(link_id(&origin, owner));
                if is_shared {
                    row["shared"] = json!(true);
                }
            }
        }
        if args
            .get(2)
            .and_then(|d| d["query"].as_str())
            .is_some_and(|q| !q.trim().is_empty())
        {
            return Ok(rows);
        }
        let mut groups = std::collections::BTreeMap::<_, Vec<_>>::new();
        for (k, b) in &reg.bindings {
            if let Some(member) = &b.member {
                if session_key(&member.provider, &member.id).ok().as_ref() == Some(k) {
                    groups
                        .entry(b.target.key())
                        .or_default()
                        .push((k, b, member));
                }
            }
        }
        for (id, mut group) in groups {
            group.sort_by_key(|(k, ..)| *k);
            let mut row = group[0].2.identity();
            row["noteId"] = json!(id);
            row["linkId"] = json!(group.iter().find_map(|(_, b, _)| b.link_id.as_ref()));
            row["shared"] = json!(true);
            row["referenceOnly"] = json!(true);
            row["revision"] = json!("");
            row["items"] = json!([]);
            row["sessions"] =
                Value::Array(group.into_iter().map(|(_, _, m)| m.identity()).collect());
            list.push(row);
        }
        Ok(rows)
    }

    // Both directions of the local link UI can extend the same per-device grant.
    // Caller holds the write lock. No network I/O or changes to the source note.
    fn link_reference(
        &self,
        reg: &mut Registry,
        action: &str,
        session: &Value,
        data: &Value,
    ) -> Result<Value> {
        let k = key(session)?;
        let other = key(&data["other"])?;
        let here = reg.bindings.get(&k);
        let there = reg.bindings.get(&other);
        if let Some(b) = here {
            if data["noteId"] != b.target.key() {
                return Err("笔记关联已变化，请重新加载".into());
            }
        }
        if action == "unlink" {
            let b = here.ok_or("会话关联已变化，请重新加载")?;
            if there.is_none_or(|t| t.target != b.target)
                || reg
                    .bindings
                    .values()
                    .filter(|t| t.target == b.target)
                    .count()
                    < 2
            {
                return Err("会话关联已变化，请重新加载".into());
            }
            reg.bindings.remove(&other);
        } else {
            let (source, blank, dest) = match (here, there) {
                (Some(b), None) => (b, other, &data["other"]),
                (None, Some(b)) => (b, k, session),
                _ => return Err("该会话已有远程关联".into()),
            };
            if connect::epoch(&self.device_dir()?, &source.target.peer)? != source.target.epoch {
                return Err("设备已重新配对，请解除后重新关联".into());
            }
            self.check_blank(reg, &blank, here.is_none().then_some(data))?;
            let mut copy = source.clone();
            copy.member = Some(Member::from_session(dest)?);
            reg.bindings.insert(blank, copy);
        }
        self.persist(reg)?;
        Ok(Value::Null)
    }

    fn check_blank(&self, reg: &Registry, k: &str, expected: Option<&Value>) -> Result<()> {
        let (_, by_id, by_owner) = self.load_links()?;
        let owner = by_id.get(k).map_or(k, |l| l.owner.as_str());
        let sub = self.root.join(owner);
        let (body, meta, revision, _, _) = self.load_note(&sub)?;
        if reg.bound(k)
            || reg.shared(owner)
            || !body.is_empty()
            || sub.join("assets").exists()
            || (owner == k && by_owner.contains_key(k))
            || (owner != k && meta.provider.is_empty())
            || Self::members(owner, &meta, &by_id, &by_owner).len() > 1
            || expected.is_some_and(|d| d["noteId"] != owner || d["revision"] != revision)
        {
            return Err("只能用没有正文、附件或其他关联的空白会话关联远程笔记".into());
        }
        Ok(())
    }

    pub fn connect(&self, args: &[Value]) -> Result<Value> {
        let action = args.first().and_then(Value::as_str).unwrap_or("");
        let session = args.get(1).unwrap_or(&Value::Null);
        let data = args.get(2).unwrap_or(&Value::Null);
        let dir = self.device_dir()?;
        let k = key(session)?;
        if action == "peers" {
            return Ok(json!({"peers":connect::peer_names(&dir)?}));
        }
        if action == "list" {
            let list = connect::request(&dir, field(data, "peer")?, &json!({"action":"list"}))?;
            return Ok(json!({"notes":list}));
        }
        // Check the target before taking any local write lock. No network I/O under
        // a notebook lock, including when two machines share in both directions.
        let binding = if action == "bind" {
            let peer = field(data, "peer")?;
            let share = field(data, "share")?;
            let epoch = connect::epoch(&dir, peer)?;
            let doc = connect::request(&dir, peer, &json!({"action":"get","share":share}))?;
            if doc["share"] != share || !doc["body"].is_string() {
                return Err("远程笔记不可用".into());
            }
            Some(Binding {
                target: Reference {
                    peer: peer.into(),
                    epoch,
                    share: share.into(),
                },
                link_id: public_id(&doc),
                member: Some(Member::from_session(session)?),
            })
        } else {
            None
        };
        let _lock = if action == "status" {
            None
        } else {
            Some(self.lock_writes()?)
        };
        let mut reg = self.registry()?;
        let (_, by_id, _) = self.load_links()?;
        let owner = by_id
            .get(&k)
            .map(|l| l.owner.clone())
            .unwrap_or_else(|| k.clone());
        let devices = connect::manage(&dir, "status", &Value::Null)?;
        match action {
            "status" => {}
            "share" => {
                let peer = field(data, "peer")?;
                let epoch = connect::epoch(&dir, peer)?;
                let title = field(data, "title")?.trim();
                if title.is_empty()
                    || title.chars().count() > 100
                    || title.chars().any(char::is_control)
                {
                    return Err("请输入 1 至 100 字的共享标题".into());
                }
                let (body, _, rev, _, _) = self.load_note(&self.root.join(&owner))?;
                if reg.bound(&k)
                    || body.trim().is_empty()
                    || data["noteId"] != owner
                    || data["revision"] != rev
                {
                    return Err("请打开一篇已保存的本地笔记后重试".into());
                }
                let ident = extract_identity(session)?;
                let writable = data["writable"] == true;
                if let Some(g) = reg
                    .grants
                    .iter_mut()
                    .find(|g| g.owner == owner && g.applies(peer, &epoch))
                {
                    g.writable = writable;
                    g.title = title.into()
                } else {
                    reg.grants.push(Grant {
                        owner: owner.clone(),
                        provider: ident.provider,
                        id: ident.id,
                        target: Reference {
                            peer: peer.into(),
                            epoch,
                            share: connect::random_id()?,
                        },
                        title: title.into(),
                        writable,
                    });
                }
            }
            "revoke" => {
                let share = field(data, "share")?;
                reg.grants
                    .retain(|g| g.owner != owner || g.target.share != share)
            }
            "bind" => {
                let binding = binding.ok_or("缺少目标")?;
                self.check_blank(&reg, &k, Some(data))?;
                if connect::epoch(&dir, &binding.target.peer)? != binding.target.epoch {
                    return Err("配对已变化".into());
                }
                reg.bindings.insert(k.clone(), binding);
            }
            "unbind" => {
                if reg
                    .bindings
                    .get(&k)
                    .is_none_or(|b| data["noteId"] != b.target.key())
                {
                    return Err("关联已变化，请刷新".into());
                }
                reg.bindings.remove(&k);
            }
            _ => return Err("未知互联操作".into()),
        }
        if action != "status" {
            self.persist(&reg)?
        }
        let origin = self.origin();
        let grants: Vec<_> = reg
            .grants
            .iter()
            .filter(|g| g.owner == owner)
            .map(|g| {
                let mut grant = g.public(&origin);
                grant["peer"] = json!(g.target.peer);
                grant["active"] =
                    json!(connect::epoch(&dir, &g.target.peer).as_ref() == Ok(&g.target.epoch));
                grant
            })
            .collect();
        let bound = reg
            .bindings
            .get(&k)
            .map(|b| json!({"peer":b.target.peer,"share":b.target.share,"noteId":b.target.key(),"linkId":b.link_id}));
        Ok(
            json!({"peers":devices["peers"],"enabled":devices["enabled"],"bound":bound,"grants":grants,"warning":devices["warning"]}),
        )
    }

    // A network caller never selects a local session or an operation outside this list.
    fn serve(&self, peer: &str, epoch: &str, data: &Value) -> Result<Value> {
        let _lock = self.lock_writes()?;
        if connect::epoch(&self.device_dir()?, peer)? != epoch {
            return Err("共享已取消或无权访问".into());
        }
        let reg = self.registry()?;
        let mut allowed = reg.grants.iter().filter(|g| g.applies(peer, epoch));
        let action = field(data, "action")?;
        if action == "ping" {
            return Ok(json!({"protocol": 1}));
        }
        if action == "list" {
            let origin = self.origin();
            return Ok(Value::Array(allowed.map(|g| g.public(&origin)).collect()));
        }
        let g = allowed
            .find(|g| data["share"] == g.target.share)
            .ok_or("共享已取消或无权访问")?;
        let mut session = json!({"provider":g.provider,"id":g.id});
        // A local member may have been detached since the grant was made.
        // Resolve the remaining members of this exact owner, never the new note
        // of the detached session.
        let (_, by_id, by_owner) = self.load_links()?;
        let original = key(&session)?;
        if by_id.get(&original).map(|e| &e.owner).unwrap_or(&original) != &g.owner {
            let meta = self.load_note(&self.root.join(&g.owner))?.1;
            session = Self::members(&g.owner, &meta, &by_id, &by_owner)
                .into_iter()
                .next()
                .ok_or("共享已取消或无权访问")?;
        }
        if reg.bound(&key(&session)?) {
            return Err("共享已取消或无权访问".into());
        }
        let mut payload = json!({"noteId":g.owner});
        match action {
            "get" => {}
            "save" | "toggle" => {
                if !g.writable {
                    return Err("只读笔记".into());
                }
                payload["revision"] = data["revision"].clone();
                payload["body"] = data["body"].clone();
                payload["pos"] = data["pos"].clone();
                if let Some(state) = data.get("state").filter(|v| !v.is_null()) {
                    payload["state"] = state.clone();
                }
            }
            "asset" => {
                let src = field(data, "src")?;
                let (body, _, _, _, _) = self.load_note(&self.root.join(&g.owner))?;
                if !body.contains(&format!("]({src})")) {
                    return Err("附件未共享".into());
                }
                payload["src"] = json!(src)
            }
            _ => return Err("共享已取消或无权访问".into()),
        }
        let doc = self.local(&[json!(action), session, payload])?;
        if action == "asset" {
            return Ok(doc);
        }
        let mut out = g.public(&self.origin());
        out["body"] = doc["body"].clone();
        out["revision"] = doc["revision"].clone();
        Ok(out)
    }
    pub(super) fn route(&self, args: &[Value]) -> Result<Value> {
        let action = args.first().and_then(Value::as_str).unwrap_or("");
        if action == "list" {
            return self.linked_list(args);
        }
        let session = args.get(1).unwrap_or(&Value::Null);
        let k = key(session)?;
        let data = args.get(2).unwrap_or(&Value::Null);
        let write = matches!(
            action,
            "announced" | "save" | "toggle" | "review" | "image" | "link" | "unlink"
        );
        let lock = if write {
            Some(self.lock_writes()?)
        } else {
            None
        };
        let mut reg = self.registry()?;
        if matches!(action, "link" | "unlink") {
            let other = key(&data["other"])?;
            if reg.bound(&k) || reg.bound(&other) {
                return self.link_reference(&mut reg, action, session, data);
            }
        }
        let Some(binding) = reg.bindings.get(&k) else {
            let mut result = self.local(args)?;
            if matches!(action, "get" | "save" | "toggle" | "review") {
                self.mark_local(&mut result, &reg);
            }
            return Ok(result);
        };
        let target = &binding.target;
        drop(lock);
        if matches!(action, "reminder" | "announced") {
            return Ok(Value::Null);
        }
        if !matches!(action, "get" | "save" | "toggle" | "asset" | "summary") {
            return Err("请在源设备上执行此操作".into());
        }
        let note_id = target.key();
        if (write || data["noteId"].is_string()) && data["noteId"] != note_id {
            return Err("笔记关联已变化，请重新加载".into());
        }
        let dir = self.device_dir()?;
        if connect::epoch(&dir, &target.peer)? != target.epoch {
            return Err("设备已重新配对，请解除后重新关联".into());
        }
        let msg = json!({"action":if action=="summary"{"get"}else{action},"share":target.share,"body":data["body"],"revision":data["revision"],"pos":data["pos"],"state":data["state"],"src":data["src"]});
        let doc = connect::request(&dir, &target.peer, &msg)?;
        if action == "asset" {
            // Only allow the same raster formats, sizes and digest-addressed paths as local images.
            let src = field(data, "src")?;
            let (hash, ext) = src
                .strip_prefix("assets/")
                .and_then(|s| s.split_once('.'))
                .ok_or("附件路径无效")?;
            let encoded = doc
                .as_str()
                .and_then(|s| s.strip_prefix(&format!("data:image/{ext};base64,")))
                .ok_or("附件类型无效")?;
            let bytes = base64_decode(encoded)?;
            if !valid_image(&bytes, ext) || sha256_hex(&bytes) != hash {
                return Err("远程图片校验失败".into());
            }
            return Ok(doc);
        }
        let body = doc["body"]
            .as_str()
            .filter(|b| b.len() <= LIMIT)
            .ok_or("远端正文无效")?;
        if doc["revision"] != sha256_hex(body.as_bytes()) || doc["share"] != target.share {
            return Err("远端版本无效".into());
        }
        let items = parse_checklist(body);
        if action == "summary" {
            return Ok(
                json!({"hasNote":!body.trim().is_empty(),"todoCount":items.iter().filter(|i|i.pending()).count()}),
            );
        }
        let devices = connect::manage(&dir, "status", &Value::Null)?;
        let name = devices["peers"]
            .as_array()
            .and_then(|peers| peers.iter().find(|p| p["id"] == target.peer))
            .map(|p| &p["name"])
            .ok_or("设备已移除")?;
        let link = binding.link_id.clone().or_else(|| public_id(&doc));
        // Lazily enrich old references after a successful authenticated read.
        // A concurrent unlink/rebind must never be undone by this response.
        if binding.member.is_none() || binding.link_id != link {
            let _guard = self.lock_writes()?;
            let mut latest = self.registry()?;
            let saved = latest
                .bindings
                .get_mut(&k)
                .filter(|b| b.target == *target)
                .ok_or("笔记关联已变化，请重新加载")?;
            saved.member = Some(Member::from_session(session)?);
            saved.link_id.clone_from(&link);
            self.persist(&latest)?;
        }
        let mut members = reg.members(target);
        members.retain(|m| key(m).ok().as_ref() != Some(&k));
        members.insert(0, session.clone());
        Ok(
            json!({"body":body,"items":items,"meta":session,"sessions":members,"noteId":note_id,"linkId":link,"revision":doc["revision"],"reviewed":false,
            "remote":{"device":name,"peer":target.peer,"share":target.share,"title":doc["title"],"writable":doc["writable"]==true}}),
        )
    }
}
