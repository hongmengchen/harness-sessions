mod remote;
use crate::sha256::{base64_decode, base64_encode, sha256_hex};
use harness_native_plugin::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::UNIX_EPOCH,
};

const LIMIT: usize = 1024 * 1024;
const MAX_IMAGE: usize = 8 * LIMIT;
/// Snapshots kept per note.
const HISTORY_MAX: usize = 20;
/// Minimum distance between two automatic snapshots of the same note.
const HISTORY_GAP_MS: u64 = 2 * 60 * 1000;
const HISTORY_DIR: &str = ".history";
const PREVIEW_CHARS: usize = 80;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct NoteMeta {
    #[serde(default)]
    provider: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    workspace: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    announced: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reviewed: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct LinkEntry {
    provider: String,
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    workspace: String,
    owner: String,
}

#[derive(Clone, Debug, Serialize)]
struct TaskItem {
    start: usize,
    pos: usize,
    done: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    cancelled: bool,
    label: String,
}

impl TaskItem {
    fn pending(&self) -> bool {
        !self.done && !self.cancelled
    }
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn valid_session(provider: &str, id: &str) -> bool {
    matches!(provider, "codex" | "claude" | "antigravity")
        && !id.is_empty()
        && id.len() <= 512
        && !id.bytes().any(|b| b < 0x20)
}

fn session_key(provider: &str, id: &str) -> Result<String> {
    if !valid_session(provider, id) {
        return Err("会话标识无效".into());
    }
    let encoded = serde_json::to_string(&[provider, id]).map_err(|e| e.to_string())?;
    Ok(sha256_hex(encoded.as_bytes()))
}

fn identity_json(provider: &str, id: &str, title: &str, workspace: &str) -> Value {
    json!({
        "provider": provider,
        "id": id,
        "title": title,
        "workspace": workspace,
    })
}

fn extract_identity(v: &Value) -> Result<NoteMeta> {
    let provider = v.get("provider").and_then(Value::as_str).unwrap_or("");
    let id = v.get("id").and_then(Value::as_str).unwrap_or("");
    if !valid_session(provider, id) {
        return Err("会话标识无效".into());
    }
    let title = v
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    let workspace = v
        .get("workspace")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(1024)
        .collect();
    Ok(NoteMeta {
        provider: provider.into(),
        id: id.into(),
        title,
        workspace,
        announced: None,
        reviewed: None,
    })
}

fn valid_image(bytes: &[u8], ext: &str) -> bool {
    if bytes.len() > MAX_IMAGE {
        return false;
    }
    match ext {
        "png" => bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        "jpeg" => bytes.len() >= 3 && bytes[..3] == [0xff, 0xd8, 0xff],
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn read_text_opt(file: &Path, max: usize) -> Result<String> {
    let meta = match fs::symlink_metadata(file) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() {
        return Err("不支持链接或异常的笔记路径".into());
    }
    if meta.len() as usize > max {
        return Err("笔记或附件过大".into());
    }
    fs::read_to_string(file).map_err(|e| e.to_string())
}

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Write `bytes` to a sibling temp file, flush it to disk, then rename over `file`.
/// A crash or a concurrent reader therefore sees either the old or the new content, never a torn file.
fn atomic_bytes(file: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let parent = file.parent().ok_or("笔记目录不可用")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(
        ".{}.tmp-{}-{}",
        file.file_name().and_then(|x| x.to_str()).unwrap_or("note"),
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let written = (|| -> std::io::Result<()> {
        let mut f = fs::File::create_new(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    // Antivirus / indexers may briefly lock the destination on Windows.
    let mut last = None;
    for attempt in 0..4 {
        match fs::rename(&tmp, file) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = Some(e);
                if attempt < 3 {
                    std::thread::sleep(std::time::Duration::from_millis(25 * (attempt + 1)));
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(last.map(|e| e.to_string()).unwrap_or_default())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Debug)]
struct Snapshot {
    id: String,
    ts: u64,
    size: u64,
}

fn snapshot_name_ok(id: &str) -> bool {
    // `<13-digit ms timestamp>-<16 hex>.md`
    let Some(stem) = id.strip_suffix(".md") else {
        return false;
    };
    let Some((ts, hash)) = stem.split_once('-') else {
        return false;
    };
    ts.len() == 13
        && ts.bytes().all(|b| b.is_ascii_digit())
        && hash.len() == 16
        && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Snapshots of one note, newest first.
fn list_snapshots(sub: &Path) -> Vec<Snapshot> {
    let mut out = Vec::new();
    let history = sub.join(HISTORY_DIR);
    if !fs::symlink_metadata(&history).is_ok_and(|meta| meta.is_dir()) { return out; }
    let Ok(rd) = fs::read_dir(history) else {
        return out;
    };
    for entry in rd.flatten() {
        let id = entry.file_name().to_string_lossy().to_string();
        if !snapshot_name_ok(&id) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
        if !meta.is_file() {
            continue;
        }
        out.push(Snapshot {
            ts: id[..13].parse().unwrap_or(0),
            size: meta.len(),
            id,
        });
    }
    out.sort_by(|a, b| b.id.cmp(&a.id));
    out
}

/// Keep a copy of `body` (the content about to be replaced) in `<note>/.history`.
/// Automatic snapshots are skipped when the newest one is younger than `HISTORY_GAP_MS`;
/// `force` (used before a restore) ignores that throttle. Identical content is never stored twice.
/// Returns whether a snapshot file was written.
fn snapshot_note(sub: &Path, body: &str, force: bool, now: u64) -> Result<bool> {
    if !force && body.trim().is_empty() {
        return Ok(false);
    }
    let history = sub.join(HISTORY_DIR);
    match fs::symlink_metadata(&history) {
        Ok(meta) if !meta.is_dir() => return Err("历史目录不可用".into()),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {},
    }
    let snaps = list_snapshots(sub);
    if !force {
        if let Some(latest) = snaps.first() {
            if now.saturating_sub(latest.ts) < HISTORY_GAP_MS {
                return Ok(false);
            }
        }
    }
    let hash = sha256_hex(body.as_bytes());
    let tag = &hash[..16];
    if snaps.iter().any(|s| s.id[14..30] == *tag) {
        return Ok(false);
    }
    // Never reuse the name of an existing snapshot (clock skew / same millisecond).
    let mut ts = now;
    if let Some(latest) = snaps.first() {
        ts = ts.max(latest.ts + 1);
    }
    atomic_bytes(
        &sub.join(HISTORY_DIR).join(format!("{ts:013}-{tag}.md")),
        body.as_bytes(),
    )?;
    for old in list_snapshots(sub).into_iter().skip(HISTORY_MAX) {
        let _ = fs::remove_file(sub.join(HISTORY_DIR).join(old.id));
    }
    Ok(true)
}

fn read_snapshot(sub: &Path, id: &str) -> Result<String> {
    let history = sub.join(HISTORY_DIR);
    let file = history.join(id);
    if !fs::symlink_metadata(history).is_ok_and(|meta| meta.is_dir())
        || !fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file()) {
        return Err("历史版本已不存在".into());
    }
    read_text_opt(&file, LIMIT)
}

fn snapshot_preview(sub: &Path, id: &str) -> String {
    use std::io::Read;
    let file = sub.join(HISTORY_DIR).join(id);
    if !fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file()) { return String::new(); }
    let Ok(f) = fs::File::open(file) else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = f.take(4096).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(PREVIEW_CHARS)
        .collect()
}

fn mtime_ms(file: &Path) -> u64 {
    fs::metadata(file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Extract GFM tasks and the local [-] state outside fences and quotes.
/// Offsets use UTF-16 code units to match JavaScript/CodeMirror positions.
fn parse_checklist(body: &str) -> Vec<TaskItem> {
    let mut items = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;
    let mut utf16_offset = 0usize;
    for raw_line in body.split_inclusive('\n') {
        let line_start = utf16_offset;
        utf16_offset += raw_line.encode_utf16().count();
        let line = raw_line.trim_end_matches(['\r', '\n']);
        let trimmed = line.trim_start_matches([' ', '\t']);

        if let Some((fence_char, fence_len)) = in_fence {
            let count = trimmed.bytes().take_while(|b| *b == fence_char as u8).count();
            if count >= fence_len && trimmed[count..].trim().is_empty() {
                in_fence = None;
            }
            continue;
        }
        if let Some(first) = trimmed.chars().next() {
            if first == '`' || first == '~' {
                let count = trimmed.bytes().take_while(|b| *b == first as u8).count();
                if count >= 3 {
                    in_fence = Some((first, count));
                    continue;
                }
            }
        }
        // Skip blockquotes.
        if trimmed.starts_with('>') {
            continue;
        }
        if let Some((marker_start, marker, label)) = parse_task_line(line) {
            let start = line_start + line[..marker_start].encode_utf16().count();
            let bracket_byte = marker_start + line[marker_start..].find('[').unwrap_or(0);
            let pos = line_start + line[..bracket_byte].encode_utf16().count() + 1;
            items.push(TaskItem {
                start,
                pos,
                done: matches!(marker, b'x' | b'X'),
                cancelled: marker == b'-',
                label: label.trim().chars().take(240).collect(),
            });
        }
    }
    items
}

fn parse_task_line(line: &str) -> Option<(usize, u8, &str)> {
    let indent = line.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
    let rest = &line[indent..];
    let after_bullet = if rest.starts_with("- ") || rest.starts_with("* ") || rest.starts_with("+ ")
    {
        &rest[2..]
    } else if rest.starts_with("-\t") || rest.starts_with("*\t") || rest.starts_with("+\t") {
        &rest[2..]
    } else {
        let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        let after_digits = &rest[digits..];
        if !(after_digits.starts_with(". ")
            || after_digits.starts_with(") ")
            || after_digits.starts_with(".\t")
            || after_digits.starts_with(")\t"))
        {
            return None;
        }
        &after_digits[2..]
    };
    let trimmed = after_bullet.trim_start_matches([' ', '\t']);
    if trimmed.len() < 3 {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes[0] != b'[' || bytes[2] != b']' {
        return None;
    }
    if !matches!(bytes[1], b' ' | b'x' | b'X' | b'-') {
        return None;
    }
    let after_box = &trimmed[3..];
    if !after_box.is_empty() && !after_box.starts_with([' ', '\t']) {
        return None;
    }
    Some((indent, bytes[1], after_box.trim_start_matches([' ', '\t'])))
}

/// Callers without a state keep the original checkbox behavior. Clicking a
/// cancelled item reopens it. Explicit changes must be one of the three states.
fn toggle_task(body: &str, target_pos: usize, state: Option<&Value>) -> Option<String> {
    let mut utf16 = 0usize;
    for (byte_idx, ch) in body.char_indices() {
        if utf16 == target_pos {
            if !matches!(ch, ' ' | 'x' | 'X' | '-') {
                return None;
            }
            let replacement = match state {
                None if ch == ' ' => "x",
                None => " ",
                Some(Value::String(s)) if s == "pending" => " ",
                Some(Value::String(s)) if s == "done" => "x",
                Some(Value::String(s)) if s == "cancelled" => "-",
                _ => return None,
            };
            let mut next = String::with_capacity(body.len());
            next.push_str(&body[..byte_idx]);
            next.push_str(replacement);
            next.push_str(&body[byte_idx + ch.len_utf8()..]);
            return Some(next);
        }
        utf16 += ch.len_utf16();
    }
    None
}

pub struct Notebook {
    root: PathBuf,
}

impl Notebook {
    pub fn new(service_dir: &Path) -> Self {
        Self {
            root: service_dir.join("notes"),
        }
    }

    fn load_links(&self) -> Result<(Vec<LinkEntry>, HashMap<String, LinkEntry>, HashMap<String, Vec<LinkEntry>>)> {
        let text = read_text_opt(&self.root.join("links.json"), 4 * LIMIT)?;
        let entries: Vec<LinkEntry> = if text.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(&text).map_err(|e| e.to_string())?
        };
        let mut by_id = HashMap::new();
        let mut by_owner: HashMap<String, Vec<LinkEntry>> = HashMap::new();
        for entry in &entries {
            let k = session_key(&entry.provider, &entry.id)?;
            if by_id.contains_key(&k) || !is_hex64(&entry.owner) || k == entry.owner {
                return Err("笔记关联数据无效，请检查备份".into());
            }
            by_id.insert(k, entry.clone());
            by_owner.entry(entry.owner.clone()).or_default().push(entry.clone());
        }
        Ok((entries, by_id, by_owner))
    }

    fn members(
        owner: &str,
        meta: &NoteMeta,
        by_id: &HashMap<String, LinkEntry>,
        by_owner: &HashMap<String, Vec<LinkEntry>>,
    ) -> Vec<Value> {
        let mut out = Vec::new();
        let orig_key = session_key(&meta.provider, &meta.id).ok();
        if let Some(ref ok) = orig_key {
            let orig_owner = by_id.get(ok).map(|e| e.owner.as_str()).unwrap_or(ok.as_str());
            if orig_owner == owner {
                out.push(identity_json(&meta.provider, &meta.id, &meta.title, &meta.workspace));
            }
        }
        if let Some(list) = by_owner.get(owner) {
            for e in list {
                let ek = session_key(&e.provider, &e.id).ok();
                if ek != orig_key {
                    out.push(identity_json(&e.provider, &e.id, &e.title, &e.workspace));
                }
            }
        }
        out
    }

    fn load_note(&self, sub: &Path) -> Result<(String, NoteMeta, String, Vec<TaskItem>, bool)> {
        let body = read_text_opt(&sub.join("note.md"), LIMIT)?;
        let raw_meta = read_text_opt(&sub.join("session.json"), LIMIT)?;
        let meta: NoteMeta = if raw_meta.trim().is_empty() {
            NoteMeta::default()
        } else {
            serde_json::from_str(&raw_meta).unwrap_or_default()
        };
        let revision = sha256_hex(body.as_bytes());
        let items = parse_checklist(&body);
        let reviewed = meta.reviewed.as_deref() == Some(revision.as_str());
        Ok((body, meta, revision, items, reviewed))
    }

    fn list(&self, query: &str) -> Result<Value> {
        if !self.root.is_dir() {
            return Ok(json!([]));
        }
        let term = query.trim().to_lowercase();
        let (_, by_id, by_owner) = self.load_links()?;
        let mut rows = Vec::new();
        let Ok(rd) = fs::read_dir(&self.root) else {
            return Ok(json!([]));
        };
        for entry in rd.flatten() {
            let k = entry.file_name().to_string_lossy().to_string();
            if !is_hex64(&k) {
                continue;
            }
            if by_id.contains_key(&k) && !by_owner.contains_key(&k) {
                continue;
            }
            let sub = entry.path();
            if !sub.is_dir() {
                continue;
            }
            let note_file = sub.join("note.md");
            let note_len = fs::metadata(&note_file).map(|m| m.len()).unwrap_or(0);
            if note_len == 0 && !by_owner.contains_key(&k) {
                continue;
            }
            match self.load_note(&sub) {
                Ok((body, meta, revision, items, _reviewed)) => {
                    if meta.provider.is_empty() || meta.id.is_empty() {
                        continue;
                    }
                    let sessions = Self::members(&k, &meta, &by_id, &by_owner);
                    if body.trim().is_empty() && sessions.len() < 2 {
                        continue;
                    }
                    if !term.is_empty() {
                        let mut hay = body.to_lowercase();
                        for s in &sessions {
                            if let Some(t) = s.get("title").and_then(Value::as_str) {
                                hay.push('\n');
                                hay.push_str(&t.to_lowercase());
                            }
                            if let Some(w) = s.get("workspace").and_then(Value::as_str) {
                                hay.push('\n');
                                hay.push_str(&w.to_lowercase());
                            }
                        }
                        if !hay.contains(&term) {
                            continue;
                        }
                    }
                    let updated = mtime_ms(&note_file).max(mtime_ms(&sub.join("session.json")));
                    rows.push((
                        updated,
                        json!({
                            "provider": meta.provider,
                            "id": meta.id,
                            "title": meta.title,
                            "workspace": meta.workspace,
                            "revision": revision,
                            "items": items,
                            "updated": updated,
                            "noteId": k,
                            "sessions": sessions,
                        }),
                    ));
                }
                Err(_) => rows.push((0, json!({"error": "有笔记无法读取，请检查笔记文件及其目录。"}))),
            }
        }
        rows.sort_by(|a, b| b.0.cmp(&a.0));
        Ok(Value::Array(rows.into_iter().map(|(_, v)| v).collect()))
    }

    fn lock_writes(&self) -> Result<fs::File> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let lock = fs::OpenOptions::new().write(true).create(true).truncate(false)
            .open(self.root.join(".write.lock")).map_err(|e| e.to_string())?;
        lock.lock().map_err(|e| e.to_string())?;
        Ok(lock)
    }

    /// `note-history` IPC: `[action, session, data]` with action `list` | `read` | `restore`.
    /// Listing and reading never write; `restore` snapshots the current text first.
    pub fn history(&self, args: &[Value]) -> Result<Value> {
        let action = args.first().and_then(Value::as_str).unwrap_or("");
        let session = args.get(1).unwrap_or(&Value::Null);
        let data = args.get(2).unwrap_or(&Value::Null);
        let _write_guard = if action == "restore" { Some(self.lock_writes()?) } else { None };
        let registry = self.registry()?;
        if registry.bound(&remote::key(session)?) { return Err("请在源设备上查看历史版本".into()); }
        let ident = extract_identity(session)?;
        let own_key = session_key(&ident.provider, &ident.id)?;
        let (_, by_id, by_owner) = self.load_links()?;
        let owner = by_id
            .get(&own_key)
            .map(|e| e.owner.clone())
            .unwrap_or_else(|| own_key.clone());
        if let Some(req) = data.get("noteId").and_then(Value::as_str) {
            if !req.is_empty() && req != owner {
                return Err("笔记关联已变化，请保留草稿并重新加载".into());
            }
        }
        let sub = self.root.join(&owner);
        let snapshot_id = || -> Result<String> {
            let id = data.get("id").and_then(Value::as_str).unwrap_or("");
            if snapshot_name_ok(id) {
                Ok(id.to_string())
            } else {
                Err("历史版本无效".into())
            }
        };
        match action {
            "list" => {
                let rows: Vec<Value> = list_snapshots(&sub)
                    .into_iter()
                    .map(|s| {
                        json!({
                            "id": s.id,
                            "ts": s.ts,
                            "size": s.size,
                            "preview": snapshot_preview(&sub, &s.id),
                        })
                    })
                    .collect();
                Ok(Value::Array(rows))
            }
            "read" => {
                let id = snapshot_id()?;
                let body = read_snapshot(&sub, &id)?;
                Ok(json!({"id": id, "ts": id[..13].parse::<u64>().unwrap_or(0), "size": body.len(), "body": body}))
            }
            "restore" => {
                let id = snapshot_id()?;
                let (cur_body, _meta, cur_rev, _, _) = self.load_note(&sub)?;
                let req_rev = data.get("revision").and_then(Value::as_str).unwrap_or("");
                if cur_rev != req_rev {
                    return Err("笔记已在其他窗口修改，请保留草稿并重新加载".into());
                }
                let body = read_snapshot(&sub, &id)?;
                if body != cur_body {
                    snapshot_note(&sub, &cur_body, true, now_ms())?;
                    atomic_bytes(&sub.join("note.md"), body.as_bytes())?;
                }
                let (body, meta, revision, items, reviewed) = self.load_note(&sub)?;
                let effective = if meta.provider.is_empty() { ident } else { meta };
                let sessions = Self::members(&owner, &effective, &by_id, &by_owner);
                let mut result = json!({
                    "body": body,
                    "meta": effective,
                    "revision": revision,
                    "items": items,
                    "reviewed": reviewed,
                    "noteId": owner,
                    "sessions": sessions,
                });
                self.mark_local(&mut result, &registry);
                Ok(result)
            }
            _ => Err("历史版本操作无效".into()),
        }
    }

    pub fn handle(&self, args: &[Value]) -> Result<Value> {
        self.route(args)
    }

    // Caller owns the notebook lock for all mutations.
    fn local(&self, args: &[Value]) -> Result<Value> {
        let action = args.first().and_then(Value::as_str).unwrap_or("");
        let session = args.get(1).unwrap_or(&Value::Null);
        let data = args.get(2).unwrap_or(&Value::Null);

        if action == "list" {
            let query = data.get("query").and_then(Value::as_str).unwrap_or("");
            return self.list(query);
        }

        let ident = extract_identity(session)?;
        let own_key = session_key(&ident.provider, &ident.id)?;
        let (_, by_id, by_owner) = self.load_links()?;
        let owner = by_id
            .get(&own_key)
            .map(|e| e.owner.clone())
            .unwrap_or_else(|| own_key.clone());
        if let Some(req_note_id) = data.get("noteId").and_then(Value::as_str) {
            if !req_note_id.is_empty() && req_note_id != owner {
                return Err("笔记关联已变化，请保留草稿并重新加载".into());
            }
        }
        let sub = self.root.join(&owner);

        match action {
            "get" => {
                let (body, meta, revision, items, reviewed) = self.load_note(&sub)?;
                let effective = if meta.provider.is_empty() { ident } else { meta };
                let sessions = Self::members(&owner, &effective, &by_id, &by_owner);
                Ok(json!({
                    "body": body,
                    "meta": effective,
                    "revision": revision,
                    "items": items,
                    "reviewed": reviewed,
                    "noteId": owner,
                    "sessions": sessions,
                }))
            }
            "summary" => {
                let (body, _meta, _rev, items, _reviewed) = self.load_note(&sub)?;
                let todo_count = items.iter().filter(|t| t.pending()).count();
                Ok(json!({
                    "hasNote": !body.trim().is_empty(),
                    "todoCount": todo_count,
                }))
            }
            "reminder" => {
                let (body, meta, revision, items, reviewed) = self.load_note(&sub)?;
                if body.trim().is_empty() {
                    return Ok(Value::Null);
                }
                if !items.is_empty() {
                    let count = items.iter().filter(|t| t.pending()).count();
                    return Ok(if count > 0 { json!({"count": count}) } else { Value::Null });
                }
                if reviewed || meta.announced.as_deref() == Some(revision.as_str()) {
                    return Ok(Value::Null);
                }
                if data.get("includeOwner").and_then(Value::as_bool) == Some(true) {
                    Ok(json!({"count": 0, "revision": revision, "noteId": owner}))
                } else {
                    Ok(json!({"count": 0, "revision": revision}))
                }
            }
            "announced" => {
                let (body, mut meta, revision, items, _reviewed) = self.load_note(&sub)?;
                let req_rev = data.get("revision").and_then(Value::as_str).unwrap_or("");
                if revision != req_rev || !items.is_empty() || body.trim().is_empty() {
                    return Ok(Value::Null);
                }
                meta.announced = Some(revision);
                if meta.provider.is_empty() {
                    meta.provider = ident.provider;
                    meta.id = ident.id;
                    meta.title = ident.title;
                    meta.workspace = ident.workspace;
                }
                atomic_bytes(
                    &sub.join("session.json"),
                    serde_json::to_string(&meta).map_err(|e| e.to_string())?.as_bytes(),
                )?;
                Ok(Value::Null)
            }
            "save" | "toggle" | "review" => {
                fs::create_dir_all(&sub).map_err(|e| e.to_string())?;
                let (cur_body, cur_meta, cur_rev, items, _reviewed) = self.load_note(&sub)?;
                let req_rev = data.get("revision").and_then(Value::as_str).unwrap_or("");
                if cur_rev != req_rev {
                    return Err("笔记已在其他窗口修改，请保留草稿并重新加载".into());
                }
                let next_body = match action {
                    "save" => data
                        .get("body")
                        .and_then(Value::as_str)
                        .ok_or("笔记内容无效")?
                        .to_string(),
                    "toggle" => {
                        let pos = data
                            .get("pos")
                            .and_then(Value::as_u64)
                            .ok_or("待办已变化，请刷新")? as usize;
                        if !items.iter().any(|t| t.pos == pos) {
                            return Err("待办已变化，请刷新".into());
                        }
                        toggle_task(&cur_body, pos, data.get("state")).ok_or("待办已变化，请刷新")?
                    }
                    _ => cur_body.clone(),
                };
                if next_body.len() > LIMIT {
                    return Err("单篇笔记不能超过 1 MB".into());
                }
                let mut next_meta = if cur_meta.provider.is_empty() {
                    ident.clone()
                } else if session_key(&cur_meta.provider, &cur_meta.id).ok().as_deref()
                    == Some(own_key.as_str())
                {
                    NoteMeta {
                        provider: cur_meta.provider,
                        id: cur_meta.id,
                        title: if ident.title.is_empty() { cur_meta.title } else { ident.title },
                        workspace: if ident.workspace.is_empty() { cur_meta.workspace } else { ident.workspace },
                        announced: cur_meta.announced,
                        reviewed: cur_meta.reviewed,
                    }
                } else {
                    cur_meta
                };
                if next_body != cur_body {
                    snapshot_note(&sub, &cur_body, false, now_ms())?;
                }
                if action == "review" {
                    next_meta.reviewed = Some(cur_rev.clone());
                }
                atomic_bytes(
                    &sub.join("session.json"),
                    serde_json::to_string(&next_meta).map_err(|e| e.to_string())?.as_bytes(),
                )?;
                if next_body != cur_body {
                    atomic_bytes(&sub.join("note.md"), next_body.as_bytes())?;
                }
                let (body, meta, revision, items, reviewed) = self.load_note(&sub)?;
                let sessions = Self::members(&owner, &meta, &by_id, &by_owner);
                Ok(json!({
                    "body": body,
                    "meta": meta,
                    "revision": revision,
                    "items": items,
                    "reviewed": reviewed,
                    "noteId": owner,
                    "sessions": sessions,
                }))
            }
            "asset" => {
                let src = data.get("src").and_then(Value::as_str).unwrap_or("");
                let rest = src.strip_prefix("assets/").ok_or("附件路径无效")?;
                let (name, ext) = rest.split_once('.').ok_or("附件路径无效")?;
                if !is_hex64(name) || !matches!(ext, "png" | "jpeg" | "webp") {
                    return Err("附件路径无效".into());
                }
                let file = sub.join("assets").join(format!("{name}.{ext}"));
                let bytes = fs::read(&file).map_err(|_| "找不到对应附件")?;
                if bytes.len() > MAX_IMAGE || sha256_hex(&bytes) != name || !valid_image(&bytes, ext) {
                    return Err("图片校验失败".into());
                }
                Ok(json!(format!("data:image/{ext};base64,{}", base64_encode(&bytes))))
            }
            "image" => {
                let ext = data.get("ext").and_then(Value::as_str).unwrap_or("");
                let b64 = data.get("base64").and_then(Value::as_str).unwrap_or("");
                if b64.len() > 12 * LIMIT {
                    return Err("图片不能超过 8 MB".into());
                }
                let bytes = base64_decode(b64)?;
                if !valid_image(&bytes, ext) {
                    return Err("请使用 PNG、JPEG 或 WebP 图片，最大 8 MB".into());
                }
                let name = format!("{}.{}", sha256_hex(&bytes), ext);
                let file = sub.join("assets").join(&name);
                if !file.exists() {
                    atomic_bytes(&file, &bytes)?;
                }
                Ok(json!(format!("assets/{name}")))
            }
            "link" | "unlink" => {
                let other = extract_identity(data.get("other").unwrap_or(&Value::Null))?;
                let other_key = session_key(&other.provider, &other.id)?;
                let (entries, by_id, by_owner) = self.load_links()?;
                let registry = self.registry()?;
                let other_owner = by_id.get(&other_key).map(|e| &e.owner).unwrap_or(&other_key);
                if registry.bound(&other_key) {
                    return Err("会话关联已变化，请重新加载".into());
                }
                let (cur_body, cur_meta, cur_rev, _, _) = self.load_note(&sub)?;
                let req_rev = data.get("revision").and_then(Value::as_str).unwrap_or("");
                if cur_rev != req_rev {
                    return Err("笔记已变化，请重新加载".into());
                }
                let orig = if cur_meta.provider.is_empty() { ident.clone() } else { cur_meta };
                let before = Self::members(&owner, &orig, &by_id, &by_owner);
                if action == "unlink" {
                    let exists = before.iter().any(|m| {
                        let p = m.get("provider").and_then(Value::as_str).unwrap_or("");
                        let i = m.get("id").and_then(Value::as_str).unwrap_or("");
                        session_key(p, i).ok().as_deref() == Some(other_key.as_str())
                    });
                    if before.len() < 2 || !exists {
                        return Err("会话关联已变化，请重新加载".into());
                    }
                    let mut next: Vec<LinkEntry> = entries
                        .into_iter()
                        .filter(|e| session_key(&e.provider, &e.id).ok().as_deref() != Some(other_key.as_str()))
                        .collect();
                    let detached = sha256_hex(format!("{other_key}:{}", std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()).as_bytes());
                    let detached_sub = self.root.join(&detached);
                    atomic_bytes(
                        &detached_sub.join("session.json"),
                        serde_json::to_string(&other).map_err(|e| e.to_string())?.as_bytes(),
                    )?;
                    next.push(LinkEntry {
                        provider: other.provider,
                        id: other.id,
                        title: other.title,
                        workspace: other.workspace,
                        owner: detached,
                    });
                    atomic_bytes(
                        &self.root.join("links.json"),
                        serde_json::to_string(&next).map_err(|e| e.to_string())?.as_bytes(),
                    )?;
                    return Ok(Value::Null);
                }
                // link
                let target_owner = by_id
                    .get(&other_key)
                    .map(|e| e.owner.clone())
                    .unwrap_or_else(|| other_key.clone());
                if target_owner == owner {
                    return Ok(Value::Null);
                }
                let target_sub = self.root.join(&target_owner);
                let (other_body, other_meta, _, _, _) = self.load_note(&target_sub)?;
                if !cur_body.is_empty() && !other_body.is_empty() {
                    return Err("两个会话都有独立笔记，请先把内容整理到一份并清空另一份；旧版摘录请从原会话重新摘录".into());
                }
                // Never move a grant to another owner or implicitly share a
                // different note when an existing shared body has been cleared.
                let here_shared = registry.shared(&owner);
                let there_shared = registry.shared(other_owner);
                if (here_shared && (there_shared || !other_body.is_empty()))
                    || (there_shared && !cur_body.is_empty()) {
                    return Err("请使用空白会话关联已共享的笔记".into());
                }
                let keep_other = there_shared || !other_body.is_empty();
                let keep_owner = if keep_other { target_owner.clone() } else { owner.clone() };
                let other_orig = if other_meta.provider.is_empty() { other.clone() } else { other_meta };
                let moved_val = if keep_other {
                    before
                } else {
                    Self::members(&target_owner, &other_orig, &by_id, &by_owner)
                };
                let mut moved_keys = HashSet::new();
                let mut moved_entries = Vec::new();
                for m in moved_val {
                    if let Ok(im) = extract_identity(&m) {
                        if let Ok(mk) = session_key(&im.provider, &im.id) {
                            moved_keys.insert(mk);
                            moved_entries.push(im);
                        }
                    }
                }
                let mut next: Vec<LinkEntry> = entries
                    .into_iter()
                    .filter(|e| !moved_keys.contains(&session_key(&e.provider, &e.id).unwrap_or_default()))
                    .collect();
                for m in moved_entries {
                    let mk = session_key(&m.provider, &m.id)?;
                    if mk != keep_owner {
                        next.push(LinkEntry {
                            provider: m.provider,
                            id: m.id,
                            title: m.title,
                            workspace: m.workspace,
                            owner: keep_owner.clone(),
                        });
                    }
                }
                atomic_bytes(
                    &self.root.join("links.json"),
                    serde_json::to_string(&next).map_err(|e| e.to_string())?.as_bytes(),
                )?;
                Ok(Value::Null)
            }
            _ => Err("笔记操作无效".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_existing_note_key() {
        let k = session_key("codex", "01a26390-df2d-7783-8f67-97f9d7358a51").unwrap();
        assert_eq!(k, "2efdb3882c1ec4825987aab2537dc1ffaf2b3c99cc9c2df000469d1fa71c2685");
    }

    #[test]
    fn checklist_and_toggle_utf16() {
        let body = "# 中文\n- [ ] 待办一\n- [x] 完成\n```\n- [ ] 代码块\n```\n> - [ ] 引用\n";
        let items = parse_checklist(body);
        assert_eq!(items.len(), 2);
        assert!(!items[0].done);
        assert_eq!(items[0].label, "待办一");
        assert!(items[1].done);
        let toggled = toggle_task(body, items[0].pos, None).unwrap();
        let after = parse_checklist(&toggled);
        assert!(after[0].done);
    }

    #[test]
    fn cancelled_markers_preserve_unicode_offsets_and_ignore_examples() {
        let body = "📝\r\n9. [-] 旧方案\r\n   - [ ] 保留子任务\r\n10. [X] 完成\r\n\r\n> - [-] 引用\r\n~~~\r\n- [-] 示例\r\n~~~\r\n- [-](https://example.com)";
        let tasks = parse_checklist(body);
        assert_eq!(tasks.len(), 3);
        assert!(tasks[0].cancelled && !tasks[0].done && !tasks[0].pending());
        assert_eq!(tasks[0].label, "旧方案");
        assert_eq!(tasks[0].pos, "📝\r\n9. [".encode_utf16().count());
        assert!(tasks[1].pending());
        assert!(tasks[2].done && !tasks[2].cancelled);
        for (state, marker) in [(None, "[ ]"), (Some(json!("done")), "[x]")] {
            let updated = toggle_task(body, tasks[0].pos, state.as_ref()).unwrap();
            assert_eq!(updated, body.replacen("[-]", marker, 1));
        }
    }

    #[test]
    fn cancelled_shared_task_clears_counts_and_can_be_reopened() {
        let dir = temp_dir("cancelled");
        let nb = Notebook::new(&dir);
        let body = "📝\n- [ ] 旧版对接\n- [x] 已交付";
        let current = save(&nb, body);
        let other = json!({"provider":"claude","id":"related","title":"related","workspace":""});
        let revision = &current["revision"];
        let note_id = &current["noteId"];
        nb.handle(&[json!("link"), session(), json!({
            "other":other,"noteId":note_id,"revision":revision
        })]).unwrap();
        let set = |rev: &Value, state: &str| nb.handle(&[json!("toggle"), other.clone(), json!({
            "revision":rev, "noteId":note_id, "pos":current["items"][0]["pos"], "state":state
        })]);
        assert!(set(revision, "invalid").is_err());
        let updated = set(revision, "cancelled").unwrap();
        assert_eq!(updated["items"][0]["done"], false);
        assert_eq!(updated["items"][0]["cancelled"], true);
        assert_eq!(updated["body"], body.replace("[ ]", "[-]"));
        assert!(set(revision, "done").is_err());
        let read = |action: &str| Notebook::new(&dir).handle(&[json!(action), session(), json!({})]).unwrap();
        assert_eq!(read("summary"), json!({"hasNote":true,"todoCount":0}));
        assert!(read("reminder").is_null());
        assert_eq!(read("list")[0]["items"][0]["cancelled"], true);
        let restored = set(&updated["revision"], "pending").unwrap();
        assert_eq!(restored["body"], body);
        assert_eq!(read("reminder"), json!({"count":1}));
        fs::remove_dir_all(&dir).unwrap();
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "hs-notebook-{tag}-{}-{}",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn session() -> Value {
        json!({"provider": "codex", "id": "session-one", "title": "demo", "workspace": ""})
    }

    fn save(nb: &Notebook, body: &str) -> Value {
        let cur = nb.handle(&[json!("get"), session(), json!({})]).unwrap();
        nb.handle(&[
            json!("save"),
            session(),
            json!({"revision": cur["revision"], "body": body}),
        ])
        .unwrap()
    }

    #[test]
    fn atomic_bytes_replaces_without_leftovers() {
        let dir = temp_dir("atomic");
        let file = dir.join("note.md");
        atomic_bytes(&file, b"first").unwrap();
        atomic_bytes(&file, b"second").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "second");
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["note.md".to_string()], "no temp files may remain");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn history_prunes_dedupes_and_throttles() {
        let dir = temp_dir("history");
        let base = 1_700_000_000_000u64;
        // Empty content is never stored.
        assert!(!snapshot_note(&dir, "  \n", false, base).unwrap());
        assert!(snapshot_note(&dir, "v0", false, base).unwrap());
        // Inside the throttle window nothing is written ...
        assert!(!snapshot_note(&dir, "v1", false, base + HISTORY_GAP_MS - 1).unwrap());
        // ... unless forced; identical content is skipped even when forced.
        assert!(snapshot_note(&dir, "v1", true, base + 1).unwrap());
        assert!(!snapshot_note(&dir, "v1", true, base + 2).unwrap());
        for i in 2..30u64 {
            let text = format!("version {i}\nbody");
            assert!(snapshot_note(&dir, &text, false, base + i * (HISTORY_GAP_MS + 1)).unwrap());
        }
        let snaps = list_snapshots(&dir);
        assert_eq!(snaps.len(), HISTORY_MAX);
        assert!(snaps.windows(2).all(|w| w[0].ts > w[1].ts), "newest first");
        assert_eq!(snapshot_preview(&dir, &snaps[0].id), "version 29");
        assert!(snaps.iter().all(|s| snapshot_name_ok(&s.id)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn note_history_list_read_restore_roundtrip() {
        let dir = temp_dir("roundtrip");
        let nb = Notebook::new(&dir);
        save(&nb, "alpha\nline two");
        save(&nb, "beta"); // snapshots "alpha..."
        let latest = save(&nb, "gamma"); // within 2 minutes: no new snapshot
        let list = nb.history(&[json!("list"), session(), json!({})]).unwrap();
        let rows = list.as_array().unwrap();
        assert_eq!(rows.len(), 1, "one snapshot per two minutes");
        assert_eq!(rows[0]["preview"], "alpha");
        assert_eq!(rows[0]["size"], "alpha\nline two".len());
        let id = rows[0]["id"].as_str().unwrap().to_string();
        let read = nb
            .history(&[json!("read"), session(), json!({"id": id})])
            .unwrap();
        assert_eq!(read["body"], "alpha\nline two");
        // Path traversal and foreign names are rejected.
        assert!(nb
            .history(&[json!("read"), session(), json!({"id": "../note.md"})])
            .is_err());
        // A stale revision must not clobber a newer note.
        assert!(nb
            .history(&[json!("restore"), session(), json!({"id": id, "revision": "stale"})])
            .is_err());
        let restored = nb
            .history(&[
                json!("restore"),
                session(),
                json!({"id": id, "revision": latest["revision"]}),
            ])
            .unwrap();
        assert_eq!(restored["body"], "alpha\nline two");
        // Restoring snapshotted the replaced text, so "gamma" can be brought back.
        let after = nb.history(&[json!("list"), session(), json!({})]).unwrap();
        let previews: Vec<&str> = after
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["preview"].as_str().unwrap())
            .collect();
        assert!(previews.contains(&"gamma"), "{previews:?}");
        // The history folder does not leak into the note list or break `get`.
        let notes = nb.handle(&[json!("list"), Value::Null, json!({})]).unwrap();
        assert_eq!(notes.as_array().unwrap().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn base64_roundtrip() {
        let data = b"harness-sessions-image-bytes";
        let enc = base64_encode(data);
        assert_eq!(base64_decode(&enc).unwrap(), data);
    }
}
