mod alerts;
mod antigravity_db;
mod notebook;
mod diagnostics;
use diagnostics::{Level, redact_log};
mod sha256;

use harness_native_plugin::{run, Handler, Result};
use notebook::Notebook;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::{Duration, Instant, UNIX_EPOCH},
};

const ID: &str = "harness-sessions";
const PAGE: usize = 40;
const HEADER_BYTES: u64 = 64 * 1024;
const TAIL_BYTES: u64 = 64 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotePin {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    pending_only: bool,
    #[serde(default)]
    one_per_note: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct AutoHide {
    sub_sessions: bool,
    empty: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Settings {
    #[serde(default = "default_final")]
    final_only: bool,
    #[serde(default = "default_view")]
    list_view: String,
    #[serde(default = "default_true")]
    note_auto_sort: bool,
    #[serde(default = "default_true")]
    session_content_default: bool,
    #[serde(default)]
    note_pin: NotePin,
    #[serde(default)]
    hidden_sessions: Vec<String>,
    #[serde(default)]
    auto_hide: AutoHide,
    #[serde(default)]
    log_level: Level,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            final_only: true,
            list_view: default_view(),
            note_auto_sort: true,
            session_content_default: true,
            note_pin: NotePin::default(),
            hidden_sessions: Vec::new(),
            auto_hide: AutoHide::default(),
            log_level: Level::default(),
        }
    }
}
impl Settings {
    // Desk's explicit v1 importer writes the five original preference names.
    // Resolve them in memory. Existing native values win in mixed files, and
    // serialization keeps the established native on-disk format.
    fn decode(bytes: &[u8]) -> serde_json::Result<Self> {
        let mut data = serde_json::from_slice::<Value>(bytes)?;
        if let Some(fields) = data.as_object_mut() {
            for (legacy, native) in [
                ("finalOnly", "final_only"),
                ("listView", "list_view"),
                ("noteAutoSort", "note_auto_sort"),
                ("showSessionContent", "session_content_default"),
                ("notePin", "note_pin"),
            ] {
                if let Some(value) = fields.remove(legacy) {
                    fields.entry(native).or_insert(value);
                }
            }
        }
        serde_json::from_value(data)
    }

    fn is_hidden(&self, session: &Session) -> bool {
        self.hidden_sessions.contains(&format!("{}:{}", session.provider, session.id))
            || (self.auto_hide.sub_sessions && session.parent_id.is_some())
            || (self.auto_hide.empty && session.empty)
    }
}
fn default_final() -> bool {
    true
}
fn default_true() -> bool {
    true
}
fn default_view() -> String {
    "projects".into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Session {
    id: String,
    title: String,
    workspace: String,
    provider: String,
    updated_at: u64,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    parent_id: Option<String>,
    #[serde(default)]
    relation_kind: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    roots: Vec<String>,
    #[serde(default)]
    summary_only: bool,
    #[serde(default)]
    empty: bool,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    live: Option<String>,
    #[serde(default)]
    process: Option<Value>,
    #[serde(skip)]
    file: PathBuf,
}

#[derive(Clone, Debug, Default)]
struct ProjectInfo {
    id: String,
    name: String,
    roots: Vec<String>,
}

struct Service {
    alerts: alerts::Alerts,
    dir: PathBuf,
    settings: Settings,
    notebook: Notebook,
    cache: Option<(Instant, Vec<Session>, Vec<ProjectInfo>)>,
}

impl Service {
    fn new() -> Result<Self> {
        let root = env::var_os("HMCK_V2_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let dir = root.join(ID);
        fs::create_dir_all(&dir).map_err(err)?;
        let file = dir.join("settings.json");
        let settings = match fs::read(&file) {
            Ok(d) => Settings::decode(&d).unwrap_or_default(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let v = Settings::default();
                atomic_write(&file, &v)?;
                v
            }
            Err(e) => return Err(err(e)),
        };
        let notebook = Notebook::new(&dir);
        Ok(Self {
            dir,
            settings,
            notebook,
            cache: None,
            alerts: alerts::Alerts::default(),
        })
    }
    fn save(&self) -> Result<()> {
        atomic_write(&self.dir.join("settings.json"), &self.settings)
    }
    fn log(&self, level: Level, line: &str) {
        if level > self.settings.log_level { return; }
        use std::io::Write;
        let path = self.dir.join("debug.log");
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > 2 * 1024 * 1024 {
                let _ = fs::rename(&path, self.dir.join("debug.log.1"));
            }
        }
        let ts = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "[{ts}] {} {}", level.label(), redact_log(line));
        }
    }
    fn homes(&self) -> (PathBuf, PathBuf, PathBuf) {
        let home = env::var_os("USERPROFILE")
            .or_else(|| env::var_os("HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let codex = env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".codex"));
        let claude = env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude"));
        let gemini = env::var_os("GEMINI_CLI_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".gemini"));
        (codex, claude, gemini)
    }
    fn files(root: &Path, compressed: bool) -> Vec<PathBuf> {
        let mut out = Vec::new();
        let Ok(rd) = fs::read_dir(root) else {
            return out;
        };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(Self::files(&p, compressed))
            } else if p.is_file()
                && ((!compressed && p.extension().is_some_and(|x| x == "jsonl"))
                    || (compressed && p.extension().is_some_and(|x| x == "zst")))
            {
                out.push(p)
            }
        }
        out
    }
    /// Read Antigravity named projects from `.gemini/config/projects/*.json`.
    fn antigravity_projects(gemini: &Path) -> Vec<ProjectInfo> {
        let mut projects = Vec::new();
        let Ok(rd) = fs::read_dir(gemini.join("config").join("projects")) else {
            return projects;
        };
        for e in rd.flatten() {
            let p = e.path();
            if !p.is_file() || p.extension().is_none_or(|x| x != "json") {
                continue;
            }
            let Ok(data) = fs::read(&p) else { continue };
            let Ok(v) = serde_json::from_slice::<Value>(&data) else {
                continue;
            };
            if v.get("sidecar").and_then(Value::as_bool).unwrap_or(false) {
                continue;
            }
            let (Some(id), Some(name)) = (
                v.get("id").and_then(Value::as_str),
                v.get("name").and_then(Value::as_str),
            ) else {
                continue;
            };
            if id.is_empty() || name.trim().is_empty() {
                continue;
            }
            let mut roots = Vec::new();
            if let Some(arr) = v
                .get("projectResources")
                .and_then(|r| r.get("resources"))
                .and_then(Value::as_array)
            {
                for r in arr {
                    let uri = r
                        .get("gitFolder")
                        .and_then(|x| x.get("folderUri"))
                        .or_else(|| r.get("folder").and_then(|x| x.get("folderUri")))
                        .or_else(|| r.get("folderUri"))
                        .and_then(Value::as_str);
                    if let Some(u) = uri {
                        let d = antigravity_db::decode_file_uri(u);
                        if !d.is_empty() {
                            roots.push(d);
                        }
                    }
                }
            }
            projects.push(ProjectInfo {
                id: format!("antigravity:{id}"),
                name: name.trim().to_string(),
                roots,
            });
        }
        projects
    }
    /// Directly locate Antigravity transcript logs and join with `conversation_summaries.db`.
    fn antigravity_sessions(gemini: &Path) -> (Vec<Session>, Vec<ProjectInfo>) {
        let projects = Self::antigravity_projects(gemini);
        let project_ids: HashSet<String> = projects.iter().map(|p| p.id.clone()).collect();
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for folder in ["antigravity", "antigravity-cli", "antigravity-insiders"] {
            let root = gemini.join(folder);
            let summaries = antigravity_db::read_summaries(&root);
            let mut log_files: HashMap<String, PathBuf> = HashMap::new();
            if let Ok(rd) = fs::read_dir(root.join("brain")) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().to_string();
                    if !is_uuid(&name) {
                        continue;
                    }
                    let logs = e.path().join(".system_generated").join("logs");
                    for candidate in ["transcript_full.jsonl", "transcript.jsonl"] {
                        let file = logs.join(candidate);
                        if let Ok(m) = fs::metadata(&file) {
                            if m.is_file() && m.len() > 0 {
                                log_files.insert(name, file);
                                break;
                            }
                        }
                    }
                }
            }
            let mut ids: Vec<String> = summaries.keys().cloned().collect();
            for k in log_files.keys() {
                if !summaries.contains_key(k) {
                    ids.push(k.clone());
                }
            }
            for id in ids {
                if !is_uuid(&id) || !seen.insert(id.clone()) {
                    continue;
                }
                let row = summaries.get(&id);
                let file = log_files.remove(&id);
                let mut parsed = file
                    .clone()
                    .and_then(|f| Self::session_from(f, "antigravity", Some(id.clone())));
                let has_summary_data = row.is_some_and(|r| {
                    r.step_count > 0
                        || !r.title.trim().is_empty()
                        || !r.preview.trim().is_empty()
                });
                if parsed.is_none() && !has_summary_data {
                    continue;
                }
                let mut title = row
                    .map(|r| {
                        let t = r.title.trim();
                        if !t.is_empty() {
                            t.to_string()
                        } else {
                            r.preview.trim().to_string()
                        }
                    })
                    .unwrap_or_default();
                if title.is_empty() {
                    title = parsed
                        .as_ref()
                        .map(|s| s.title.clone())
                        .filter(|t| t != "未命名会话")
                        .unwrap_or_default();
                }
                if title.is_empty() {
                    if let Some(agent) = row.map(|r| r.agent_name.trim()).filter(|a| !a.is_empty()) {
                        title = format!("子会话 · {agent}");
                    } else {
                        title = "未命名会话".into();
                    }
                }
                let mut roots = Vec::new();
                if let Some(r) = row {
                    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&r.workspace_uris) {
                        for u in arr.iter().filter_map(Value::as_str) {
                            let d = antigravity_db::decode_file_uri(u);
                            if !d.is_empty() {
                                roots.push(d);
                            }
                        }
                    }
                }
                let workspace = roots.first().cloned().unwrap_or_default();
                let updated_at = row
                    .and_then(|r| {
                        let ts = r.last_modified_time.replace(' ', "T");
                        parse_timestamp_ms(&ts)
                    })
                    .or_else(|| parsed.as_ref().map(|s| s.updated_at))
                    .unwrap_or(0);
                let project_id = row
                    .map(|r| format!("antigravity:{}", r.project_id))
                    .filter(|pid| project_ids.contains(pid));
                let parent_id = row
                    .map(|r| r.parent_conversation_id.trim().to_string())
                    .filter(|p| !p.is_empty() && p != &id);
                let relation_kind = parent_id.as_ref().map(|_| "child".to_string());
                let (live, process) = row
                    .map(|r| {
                        let st = antigravity_live_status(&r.status, r.not_fully_idle, r.killed);
                        let proc_val = if r.not_fully_idle || st == "working" {
                            Some(json!({
                                "kind": if r.not_fully_idle && r.status == "CASCADE_RUN_STATUS_IDLE" { "background" } else { "interactive" },
                                "alive": true,
                                "state": r.status,
                            }))
                        } else {
                            None
                        };
                        (Some(st.to_string()), proc_val)
                    })
                    .unwrap_or((None, None));
                let ag_model = parsed.as_ref().and_then(|s| s.model.clone());
                let session = Session {
                    id,
                    title: clip(&title.replace(['\r', '\n'], " "), 160),
                    workspace,
                    provider: "antigravity".into(),
                    updated_at,
                    archived: false,
                    parent_id,
                    relation_kind,
                    project_id,
                    roots,
                    summary_only: file.is_none(),
                    empty: parsed.as_ref().is_some_and(|s| s.empty),
                    model: ag_model,
                    live,
                    process,
                    file: parsed
                        .take()
                        .map(|s| s.file)
                        .unwrap_or_default(),
                };
                out.push(session);
            }
        }
        (out, projects)
    }
    /// Read Claude Desktop metadata (`claude-code-sessions`) for side chats, child sessions, and fallback titles.
    fn claude_desktop_meta(known: &HashSet<String>) -> (HashMap<String, (String, String)>, HashMap<String, String>) {
        let mut relations: HashMap<String, (String, String)> = HashMap::new();
        let mut titles: HashMap<String, String> = HashMap::new();
        let mut conflicts = HashSet::new();
        let mut roots = Vec::new();
        if let Some(app_data) = env::var_os("APPDATA") {
            roots.push(PathBuf::from(app_data).join("Claude").join("claude-code-sessions"));
        }
        if let Some(local_data) = env::var_os("LOCALAPPDATA") {
            let dir = PathBuf::from(local_data).join("Claude-Data");
            if let Ok(rd) = fs::read_dir(dir) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().to_string();
                    if e.path().is_dir() && name.to_ascii_lowercase().starts_with("claude_") {
                        roots.push(e.path().join("claude-code-sessions"));
                    }
                }
            }
        }
        for root in roots {
            let Ok(accounts) = fs::read_dir(&root) else { continue };
            for acc in accounts.flatten() {
                if !acc.path().is_dir() { continue; }
                let Ok(orgs) = fs::read_dir(acc.path()) else { continue };
                for org in orgs.flatten() {
                    let folder = org.path();
                    if !folder.is_dir() { continue; }
                    let mut by_native: HashMap<String, Option<String>> = HashMap::new();
                    let mut by_cli: HashMap<String, Option<String>> = HashMap::new();
                    let mut rows = Vec::new();
                    let Ok(entries) = fs::read_dir(&folder) else { continue };
                    for entry in entries.flatten().take(10_000) {
                        let p = entry.path();
                        let fname = entry.file_name().to_string_lossy().to_string();
                        if !p.is_file() || !fname.to_ascii_lowercase().ends_with(".json") {
                            continue;
                        }
                        if let Ok(m) = fs::metadata(&p) {
                            if m.len() > 1024 * 1024 { continue; }
                        }
                        let Ok(raw) = fs::read(&p) else { continue };
                        let Ok(v) = serde_json::from_slice::<Value>(&raw) else { continue };
                        let Some(cli) = v.get("cliSessionId").and_then(Value::as_str) else { continue };
                        if !is_uuid(cli) || !known.contains(cli) { continue; }
                        if let Some(t) = v.get("title").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()) {
                            titles.entry(cli.to_string()).or_insert_with(|| t.to_string());
                        }
                        let native = fname.trim_end_matches(".json").to_string();
                        let detached = v.get("lineageDetached").and_then(Value::as_bool).unwrap_or(false);
                        let spawned = v.get("spawnedFrom");
                        let from_id = spawned
                            .and_then(|x| x.get("sessionId"))
                            .and_then(Value::as_str)
                            .or_else(|| v.get("forkedFromSessionId").and_then(Value::as_str))
                            .map(String::from);
                        let btw = spawned
                            .and_then(|x| x.get("btw"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        by_native
                            .entry(native.clone())
                            .and_modify(|x| *x = None)
                            .or_insert_with(|| Some(cli.to_string()));
                        by_cli
                            .entry(cli.to_string())
                            .and_modify(|x| *x = None)
                            .or_insert_with(|| Some(cli.to_string()));
                        if !detached {
                            if let Some(fid) = from_id {
                                rows.push((cli.to_string(), fid, btw));
                            }
                        }
                    }
                    for (cli, fid, btw) in rows {
                        let parent = by_native
                            .get(&fid)
                            .and_then(Clone::clone)
                            .or_else(|| by_cli.get(&fid).and_then(Clone::clone));
                        let Some(parent) = parent else { continue };
                        if parent == cli { continue; }
                        let kind = if btw { "side" } else { "child" }.to_string();
                        if let Some(prev) = relations.get(&cli) {
                            if prev.0 != parent || prev.1 != kind {
                                conflicts.insert(cli);
                            }
                        } else {
                            relations.insert(cli, (parent, kind));
                        }
                    }
                }
            }
        }
        for id in conflicts {
            relations.remove(&id);
        }
        (relations, titles)
    }
    /// Read at most `max_bytes` from a plain JSONL or Zstd-compressed log.
    fn read_prefix(file: &Path, max_bytes: u64) -> Result<Vec<u8>> {
        let f = fs::File::open(file).map_err(err)?;
        let mut buf = Vec::new();
        if file.extension().is_some_and(|x| x == "zst") {
            let decoder = zstd::stream::Decoder::new(f).map_err(err)?;
            decoder.take(max_bytes).read_to_end(&mut buf).map_err(err)?;
        } else {
            f.take(max_bytes).read_to_end(&mut buf).map_err(err)?;
        }
        Ok(buf)
    }
    /// Read the last `max_bytes` from a plain JSONL file (for trailing `custom-title` / `summary` / `last-prompt`).
    fn read_tail(file: &Path, max_bytes: u64) -> Vec<u8> {
        let Ok(mut f) = fs::File::open(file) else {
            return Vec::new();
        };
        let Ok(len) = f.metadata().map(|m| m.len()) else {
            return Vec::new();
        };
        if len <= max_bytes {
            return Vec::new();
        }
        if f.seek(SeekFrom::Start(len - max_bytes)).is_err() {
            return Vec::new();
        }
        let mut buf = Vec::new();
        let _ = f.read_to_end(&mut buf);
        // Drop partial first line
        if let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            buf.drain(..=pos);
        }
        buf
    }
    fn bytes(file: &Path) -> Result<Vec<u8>> {
        let raw = fs::read(file).map_err(err)?;
        if file.extension().is_some_and(|x| x == "zst") {
            zstd::stream::decode_all(raw.as_slice()).map_err(err)
        } else {
            Ok(raw)
        }
    }
    fn text(v: &Value) -> String {
        match v {
            Value::String(s) => s.clone(),
            Value::Array(a) => a
                .iter()
                .map(|x| {
                    if x.get("text").is_some() {
                        Self::text(&x["text"])
                    } else {
                        Self::text(x)
                    }
                })
                .collect::<Vec<_>>()
                .join("\n"),
            Value::Object(o) => o.get("text").map(Self::text).unwrap_or_default(),
            _ => String::new(),
        }
    }
    fn session_from(file: PathBuf, provider: &str, forced_id: Option<String>) -> Option<Session> {
        let meta = fs::metadata(&file).ok()?;
        let bytes = Self::read_prefix(&file, HEADER_BYTES).ok()?;
        let mut id = forced_id.unwrap_or_else(|| {
            file.file_stem()
                .map(|s| s.to_string_lossy().trim_end_matches(".jsonl").to_string())
                .unwrap_or_default()
        });
        if id.is_empty() {
            return None;
        }
        let mut title = String::new();
        let mut custom_title = String::new();
        let mut last_prompt = String::new();
        let mut workspace = String::new();
        let mut model: Option<String> = None;
        let mut parent_id = None;
        let mut is_child = false;
        let mut has_turn = false;
        let mut complete_header = meta.len() <= HEADER_BYTES && file.extension().is_some_and(|e| e == "jsonl")
            && bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()).take(161).count() <= 160;
        let mut updated = meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        for line in bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()).take(160) {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                complete_header = false;
                continue;
            };
            let payload = v.get("payload").unwrap_or(&v);
            let row_type = v.get("type").and_then(Value::as_str).unwrap_or("");
            if provider == "codex" && row_type == "session_meta" {
                let spawn_parent = payload.pointer("/source/subagent/thread_spawn/parent_thread_id").and_then(Value::as_str);
                let attached_parent = payload.get("attached_thread_parent_id").and_then(Value::as_str);
                if let Some(parent) = spawn_parent.or(attached_parent).filter(|id| !id.is_empty()) {
                    parent_id = Some(parent.to_string());
                    is_child = spawn_parent.is_some();
                }
                if let Some(x) = payload
                    .get("id")
                    .or_else(|| payload.get("session_id"))
                    .and_then(Value::as_str)
                {
                    if !x.is_empty() {
                        id = x.into();
                    }
                }
            }
            if workspace.is_empty() {
                workspace = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .or_else(|| v.get("cwd").and_then(Value::as_str))
                    .unwrap_or("")
                    .into();
            }
            let kind = payload
                .get("type")
                .and_then(Value::as_str)
                .or_else(|| v.get("type").and_then(Value::as_str))
                .unwrap_or("");
            has_turn |= match provider {
                "codex" => matches!(kind, "userMessage" | "agentMessage" | "user_message" | "agent_message")
                    || (row_type == "response_item" && matches!(payload["role"].as_str(), Some("user" | "assistant"))),
                "claude" => matches!(kind, "user" | "assistant") && v["isMeta"] != true,
                "antigravity" => matches!(kind, "USER_INPUT" | "PLANNER_RESPONSE"),
                _ => false,
            };
            if provider == "claude" {
                if let Some(ct) = v.get("customTitle").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                    custom_title = ct.replace(['\r', '\n'], " ");
                } else if custom_title.is_empty() {
                    if let Some(sum) = v.get("summary").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        custom_title = sum.replace(['\r', '\n'], " ");
                    } else if let Some(ai) = v.get("aiTitle").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        custom_title = ai.replace(['\r', '\n'], " ");
                    }
                }
            }
            if title.is_empty() {
                title = payload
                    .get("title")
                    .and_then(Value::as_str)
                    .or_else(|| payload.get("customTitle").and_then(Value::as_str))
                    .or_else(|| payload.get("firstPrompt").and_then(Value::as_str))
                    .unwrap_or("")
                    .trim()
                    .replace(['\r', '\n'], " ");
                if title.is_empty() {
                    let is_meta = v.get("isMeta").and_then(Value::as_bool).unwrap_or(false);
                    if !is_meta
                        && ((provider == "codex" && kind == "userMessage")
                            || (provider == "claude" && kind == "user")
                            || (provider == "antigravity" && kind == "USER_INPUT"))
                    {
                        let raw = if provider == "claude" {
                            v.get("message")
                                .and_then(|m| m.get("content"))
                                .map(Self::text)
                                .unwrap_or_default()
                        } else {
                            Self::text(payload.get("content").unwrap_or(&Value::Null))
                        };
                        let cleaned = clean_title_text(&raw);
                        if !cleaned.is_empty() {
                            title = cleaned;
                        }
                    }
                }
            }
            if let Some(t) = v.get("timestamp").and_then(Value::as_str) {
                if let Some(ts) = parse_timestamp_ms(t) {
                    updated = updated.max(ts);
                }
            }
            if provider != "claude" && !workspace.is_empty() && !title.is_empty() && (has_turn || !complete_header) {
                break;
            }
        }
        // Scan trailing bytes for Claude custom-title / summary / ai-title / last-prompt,
        // and for Claude/Antigravity active model name.
        if provider == "claude" || provider == "antigravity" {
            let tail = Self::read_tail(&file, TAIL_BYTES);
            let scan_bytes = if tail.is_empty() { bytes.as_slice() } else { tail.as_slice() };
            for line in scan_bytes.split(|b| *b == b'\n').rev() {
                if line.is_empty() {
                    continue;
                }
                let Ok(v) = serde_json::from_slice::<Value>(line) else {
                    continue;
                };
                if model.is_none() {
                    if let Some(m) = v
                        .get("model")
                        .and_then(Value::as_str)
                        .or_else(|| {
                            v.get("message")
                                .and_then(|msg| msg.get("model"))
                                .and_then(Value::as_str)
                        })
                        .or_else(|| {
                            v.get("payload")
                                .and_then(|p| p.get("model"))
                                .and_then(Value::as_str)
                        })
                    {
                        let trimmed = m.trim();
                        if !trimmed.is_empty() {
                            model = Some(trimmed.to_string());
                        }
                    }
                }
                if provider == "claude" {
                    if custom_title.is_empty() {
                        if let Some(ct) = v.get("customTitle").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                            custom_title = ct.replace(['\r', '\n'], " ");
                        } else if let Some(sum) = v.get("summary").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                            custom_title = sum.replace(['\r', '\n'], " ");
                        } else if let Some(ai) = v.get("aiTitle").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                            custom_title = ai.replace(['\r', '\n'], " ");
                        }
                    }
                    if last_prompt.is_empty() {
                        if let Some(lp) = v.get("lastPrompt").and_then(Value::as_str) {
                            let cleaned = clean_title_text(lp);
                            if !cleaned.is_empty() {
                                last_prompt = cleaned;
                            }
                        }
                    }
                }
                if let Some(t) = v.get("timestamp").and_then(Value::as_str) {
                    if let Some(ts) = parse_timestamp_ms(t) {
                        updated = updated.max(ts);
                    }
                }
                if model.is_some() && (provider != "claude" || !custom_title.is_empty()) {
                    break;
                }
            }
        }
        let final_title = if !custom_title.is_empty() {
            custom_title
        } else if !title.is_empty() {
            title
        } else if !last_prompt.is_empty() {
            last_prompt
        } else {
            "未命名会话".into()
        };
        let parent_id = parent_id.filter(|parent| parent != &id);
        Some(Session {
            id,
            title: clip(&final_title, 160),
            workspace,
            provider: provider.into(),
            updated_at: updated,
            archived: false,
            relation_kind: parent_id.as_ref().map(|_| if is_child { "child" } else { "side" }.into()),
            parent_id,
            project_id: None,
            roots: Vec::new(),
            summary_only: false,
            empty: complete_header && !has_turn,
            model,
            live: None,
            process: None,
            file,
        })
    }
    fn scan_sessions(&self) -> (Vec<Session>, Vec<ProjectInfo>) {
        let (codex, claude, gemini) = self.homes();
        let mut out = Vec::new();
        let codex_threads = antigravity_db::read_codex_threads(&codex);
        for (dir, archived) in [
            (codex.join("sessions"), false),
            (codex.join("archived_sessions"), true),
        ] {
            for p in Self::files(&dir, false).into_iter().chain(Self::files(&dir, true)) {
                if let Some(mut s) = Self::session_from(p, "codex", None) {
                    s.archived = archived;
                    if let Some(t) = codex_threads.get(&s.id) {
                        let best = if !t.name.trim().is_empty() {
                            t.name.trim()
                        } else if !t.title.trim().is_empty() {
                            t.title.trim()
                        } else {
                            t.first_user_message.trim()
                        };
                        if !best.is_empty() && s.title == "未命名会话" {
                            let cleaned = clean_title_text(best);
                            if !cleaned.is_empty() {
                                s.title = clip(&cleaned, 160);
                            }
                        }
                        if s.workspace.is_empty() && !t.cwd.is_empty() {
                            s.workspace = t.cwd.clone();
                        }
                        if !t.first_user_message.trim().is_empty() { s.empty = false; }
                        if s.parent_id.is_none() && !t.parent_id.is_empty() && t.parent_id != s.id {
                            s.parent_id = Some(t.parent_id.clone());
                            s.relation_kind = Some("side".into());
                        }
                        if t.updated_at_ms > 0 {
                            s.updated_at = s.updated_at.max(t.updated_at_ms as u64);
                        }
                        if s.model.is_none() && !t.model.trim().is_empty() {
                            s.model = Some(t.model.trim().to_string());
                        }
                        if t.archived {
                            s.archived = true;
                        }
                    }
                    out.push(s);
                }
            }
        }
        let mut claude_sessions = Vec::new();
        let mut claude_ids = HashSet::new();
        for p in Self::files(&claude.join("projects"), false) {
            // Detect `<project>/<parent-session-id>/subagents/<agent>.jsonl`
            let parent_from_path = p
                .parent()
                .filter(|d| d.file_name().is_some_and(|n| n == "subagents"))
                .and_then(|d| d.parent())
                .and_then(|d| d.file_name())
                .map(|n| n.to_string_lossy().to_string())
                .filter(|n| is_uuid(n));
            if let Some(mut s) = Self::session_from(p, "claude", None) {
                if let Some(pid) = parent_from_path {
                    s.parent_id = Some(pid);
                    s.relation_kind = Some("child".into());
                }
                claude_ids.insert(s.id.clone());
                claude_sessions.push(s);
            }
        }
        let (desktop_relations, desktop_titles) = Self::claude_desktop_meta(&claude_ids);
        let claude_live = read_claude_live_sessions(&claude);
        for s in &mut claude_sessions {
            if s.parent_id.is_none() {
                if let Some((pid, kind)) = desktop_relations.get(&s.id) {
                    s.parent_id = Some(pid.clone());
                    s.relation_kind = Some(kind.clone());
                }
            }
            if s.title == "未命名会话" {
                if let Some(t) = desktop_titles.get(&s.id) {
                    s.title = clip(&t.replace(['\r', '\n'], " "), 160);
                }
            }
            if let Some((live, proc_info)) = claude_live.get(&s.id) {
                s.live = Some(live.clone());
                s.process = Some(proc_info.clone());
            }
        }
        out.extend(claude_sessions);
        let (ag_sessions, ag_projects) = Self::antigravity_sessions(&gemini);
        out.extend(ag_sessions);
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let mut seen = HashSet::new();
        out.retain(|x| seen.insert(format!("{}:{}", x.provider, x.id)));
        (out, ag_projects)
    }
    fn ensure_cache(&mut self, force_refresh: bool) -> (&[Session], &[ProjectInfo]) {
        let expired = self
            .cache
            .as_ref()
            .map(|(t, _, _)| t.elapsed() >= CACHE_TTL)
            .unwrap_or(true);
        if force_refresh || expired {
            let (list, projects) = self.scan_sessions();
            self.cache = Some((Instant::now(), list, projects));
        }
        let (_, list, projects) = self.cache.as_ref().unwrap();
        (list, projects)
    }
    fn sessions(&mut self, force_refresh: bool) -> &[Session] {
        self.ensure_cache(force_refresh).0
    }
    fn public(s: &Session) -> Value {
        let mut obj = json!({
            "id": s.id,
            "title": s.title,
            "workspace": s.workspace,
            "updatedAt": s.updated_at,
            "archived": s.archived,
            "provider": s.provider,
        });
        if let Some(pid) = &s.parent_id {
            obj["parentId"] = json!(pid);
        }
        if let Some(kind) = &s.relation_kind {
            obj["relationKind"] = json!(kind);
        }
        if let Some(pid) = &s.project_id {
            obj["projectId"] = json!(pid);
        }
        if !s.roots.is_empty() {
            obj["roots"] = json!(s.roots);
        }
        obj["empty"] = json!(s.empty);
        if s.summary_only {
            obj["summaryOnly"] = json!(true);
        }
        if let Some(model) = &s.model {
            obj["model"] = json!(model);
        }
        if let Some(live) = &s.live {
            if matches!(live.as_str(), "working" | "waiting" | "failed") {
                obj["hook"] = json!({"live": live});
            }
        }
        obj
    }
    fn provider(id: &str, all: &[Session], configured: &[ProjectInfo], archived: bool) -> Value {
        let name = match id {
            "codex" => "Codex",
            "claude" => "Claude Code",
            _ => "Antigravity",
        };
        let rows = all
            .iter()
            .filter(|x| x.provider == id && x.archived == archived)
            .collect::<Vec<_>>();
        let mut projects: Vec<Value> = Vec::new();
        // Index configured aliases once. Walking the growing project list for
        // each session was quadratic for many independent worktrees.
        let mut seen = HashSet::new();
        if id == "antigravity" && !archived {
            for p in configured {
                seen.insert(p.id.as_str());
                seen.extend(p.roots.iter().map(String::as_str));
                projects.push(json!({
                    "id": p.id,
                    "name": p.name,
                    "roots": p.roots,
                }));
            }
        }
        for s in &rows {
            let root = s.workspace.as_str();
            if !root.is_empty() && seen.insert(root) {
                projects.push(json!({
                    "id": root,
                    "name": Path::new(root).file_name().and_then(|x| x.to_str()).unwrap_or(root),
                    "roots": [root]
                }));
            }
        }
        let sessions: Vec<_> = rows.into_iter().map(Self::public).collect();
        json!({"id":id,"name":name,"status":"ready","sessions":sessions,"projects":projects,"cursor":null})
    }
    fn find(&mut self, provider: &str, id: &str) -> Result<Session> {
        if let Some(s) = self
            .sessions(false)
            .iter()
            .find(|s| s.provider == provider && s.id == id)
            .cloned()
        {
            return Ok(s);
        }
        self.sessions(true)
            .iter()
            .find(|s| s.provider == provider && s.id == id)
            .cloned()
            .ok_or_else(|| "找不到该会话。请刷新列表。".into())
    }
    fn messages(&self, s: &Session, final_only: bool) -> Result<Vec<Value>> {
        let data = Self::bytes(&s.file)?;
        let mut out = Vec::new();
        for line in data.split(|b| *b == b'\n') {
            if line.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            let payload = v.get("payload").unwrap_or(&v);
            let kind = payload
                .get("type")
                .and_then(Value::as_str)
                .or_else(|| v.get("type").and_then(Value::as_str))
                .unwrap_or("");
            let content = if s.provider == "antigravity" {
                match kind {
                    "USER_INPUT" => Some(("user", payload.get("content").unwrap_or(&Value::Null))),
                    "PLANNER_RESPONSE" => {
                        Some(("assistant", payload.get("content").unwrap_or(&Value::Null)))
                    }
                    "ERROR_MESSAGE" => {
                        Some(("activity", payload.get("content").unwrap_or(&Value::Null)))
                    }
                    _ => None,
                }
            } else if s.provider == "claude" {
                let message = v.get("message").unwrap_or(payload);
                match v.get("type").and_then(Value::as_str).unwrap_or("") {
                    "user" => Some(("user", message.get("content").unwrap_or(message))),
                    "assistant" => Some(("assistant", message.get("content").unwrap_or(message))),
                    "system" => Some(("activity", message)),
                    _ => None,
                }
            } else {
                match kind {
                    "userMessage" => Some(("user", payload.get("content").unwrap_or(&Value::Null))),
                    "agentMessage" => {
                        Some(("assistant", payload.get("text").unwrap_or(&Value::Null)))
                    }
                    "commandExecution" if !final_only => Some(("activity", payload)),
                    _ => None,
                }
            };
            if let Some((role, content)) = content {
                let raw = Self::text(content);
                let text = if s.provider == "antigravity" && role == "user" {
                    extract_user_request(&raw).trim().to_string()
                } else {
                    raw.trim().to_string()
                };
                if !text.is_empty() {
                    out.push(json!({"role":role,"blocks":[{"text":text}]}));
                }
            }
        }
        if final_only {
            out.retain(|x| x["role"] == "user" || x["role"] == "assistant");
        }
        if out.len() > PAGE {
            out = out.split_off(out.len() - PAGE);
        }
        Ok(out)
    }
    fn handle(&mut self, method: &str, args: &[Value]) -> Result<Value> {
        match method {
            "mode" => {
                if let Some(v) = args.first().and_then(Value::as_bool) {
                    self.settings.final_only = v;
                    self.save()?
                }
                Ok(json!(self.settings.final_only))
            }
            "list-view" => {
                if let Some(v) = args.first().and_then(Value::as_str) {
                    if v == "recent" || v == "projects" {
                        self.settings.list_view = v.into();
                        self.save()?
                    }
                }
                Ok(json!(self.settings.list_view))
            }
            "note-auto-sort" => {
                if let Some(v) = args.first().and_then(Value::as_bool) {
                    self.settings.note_auto_sort = v;
                    self.save()?;
                }
                Ok(json!(self.settings.note_auto_sort))
            }
            "note-pin" => {
                if let Some(patch) = args.first().and_then(Value::as_object) {
                    if let Some(v) = patch.get("enabled").and_then(Value::as_bool) {
                        self.settings.note_pin.enabled = v;
                    }
                    if let Some(v) = patch.get("pendingOnly").and_then(Value::as_bool) {
                        self.settings.note_pin.pending_only = v;
                    }
                    if let Some(v) = patch.get("onePerNote").and_then(Value::as_bool) {
                        self.settings.note_pin.one_per_note = v;
                    }
                    self.save()?;
                }
                Ok(json!({
                    "enabled": self.settings.note_pin.enabled,
                    "pendingOnly": self.settings.note_pin.pending_only,
                    "onePerNote": self.settings.note_pin.one_per_note,
                }))
            }
            "auto-hide" => {
                if let Some(value) = args.first() {
                    self.settings.auto_hide = serde_json::from_value(value.clone()).map_err(err)?;
                    self.save()?;
                }
                Ok(json!(self.settings.auto_hide))
            }
            "log-level" => {
                if let Some(value) = args.first() {
                    self.settings.log_level = serde_json::from_value(value.clone()).map_err(err)?;
                    self.save()?;
                }
                Ok(json!(self.settings.log_level))
            }
            "diagnostics" => {
                let mut settings = serde_json::to_value(&self.settings).map_err(err)?;
                settings.as_object_mut().unwrap().remove("hidden_sessions");
                let logs = diagnostics::recent_logs(&self.dir);
                let (sessions, _) = self.ensure_cache(false);
                let counts: HashMap<_, _> = ["codex", "claude", "antigravity"].into_iter()
                    .map(|id| (id, sessions.iter().filter(|s| s.provider == id && !s.archived).count()))
                    .collect();
                Ok(json!({"version":env!("CARGO_PKG_VERSION"), "system":{"os":env::consts::OS,"arch":env::consts::ARCH},
                    "providers":counts,"settings":settings,"logs":logs}))
            }
            "hidden-sessions" => {
                if let (Some(action), Some(key)) = (
                    args.first().and_then(Value::as_str),
                    args.get(1).and_then(Value::as_str),
                ) {
                    if !key.is_empty() {
                        match action {
                            "hide" => {
                                if !self.settings.hidden_sessions.iter().any(|k| k == key) {
                                    self.settings.hidden_sessions.push(key.to_string());
                                    self.save()?;
                                }
                            }
                            "unhide" => {
                                let prev = self.settings.hidden_sessions.len();
                                self.settings.hidden_sessions.retain(|k| k != key);
                                if self.settings.hidden_sessions.len() != prev {
                                    self.save()?;
                                }
                            }
                            _ => return Err("未知的隐藏操作".into()),
                        }
                    }
                }
                Ok(json!(self.settings.hidden_sessions))
            }
            "session-content-default" => {
                if let Some(v) = args.first().and_then(Value::as_bool) {
                    self.settings.session_content_default = v;
                    self.save()?;
                }
                Ok(json!(self.settings.session_content_default))
            }
            "harness-list" => {
                let archived = args.first().and_then(Value::as_str) == Some("archived");
                let (all, ag_projects) = self.ensure_cache(true);
                Ok(json!({
                    "providers": [
                        Self::provider("codex", all, &[], archived),
                        Self::provider("claude", all, &[], archived),
                        Self::provider("antigravity", all, ag_projects, archived),
                    ]
                }))
            }
            "harness-recent" => {
                let all = self.sessions(false);
                Ok(json!({
                    "sessions": all.iter().filter(|s| s.provider == "codex" && !s.archived).take(PAGE).map(Self::public).collect::<Vec<_>>(),
                    "cursor": null
                }))
            }
            "harness-overview" => {
                let checked_at = std::time::SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;
                let settings = self.settings.clone();
                let (all, _) = self.ensure_cache(true);
                let providers = ["codex", "claude", "antigravity"]
                    .iter()
                    .map(|id| {
                        let name = match *id {
                            "codex" => "Codex",
                            "claude" => "Claude Code",
                            _ => "Antigravity",
                        };
                        let rows: Vec<&Session> = all
                            .iter()
                            .filter(|s| {
                                s.provider == *id
                                    && !s.archived
                                    && !settings.is_hidden(s)
                            })
                            .collect();
                        let total = rows.len();
                        let mut working = 0usize;
                        let mut waiting = 0usize;
                        let mut unknown = 0usize;
                        let mut last_updated = 0u64;
                        let mut active: Vec<&Session> = Vec::new();
                        for s in &rows {
                            if s.updated_at > last_updated {
                                last_updated = s.updated_at;
                            }
                            match s.live.as_deref() {
                                Some("working") => {
                                    working += 1;
                                    active.push(s);
                                }
                                Some("waiting") => {
                                    waiting += 1;
                                    active.push(s);
                                }
                                Some("idle" | "done" | "failed" | "stopped") => {}
                                _ => unknown += 1,
                            }
                        }
                        let other = total.saturating_sub(working + waiting + unknown);
                        active.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
                        let active_json: Vec<Value> = active
                            .into_iter()
                            .take(20)
                            .map(|s| {
                                let mut v = Self::public(s);
                                if let Some(obj) = v.as_object_mut() {
                                    obj.insert("live".into(), json!(s.live.as_deref().unwrap_or("working")));
                                }
                                v
                            })
                            .collect();
                        let live_supported = matches!(*id, "claude" | "antigravity");
                        json!({
                            "id": id,
                            "name": name,
                            "status": "ready",
                            "liveSupported": live_supported,
                            "complete": true,
                            "lastUpdated": if last_updated > 0 { json!(last_updated) } else { Value::Null },
                            "counts": {
                                "total": total,
                                "working": working,
                                "waiting": waiting,
                                "unknown": unknown,
                                "other": other,
                            },
                            "active": active_json,
                        })
                    })
                    .collect::<Vec<_>>();
                Ok(json!({
                    "checkedAt": checked_at,
                    "providers": providers,
                }))
            }
            "harness-more" => {
                let provider = arg(args, 0)?;
                let query = args
                    .get(2)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_lowercase();
                let start = args.get(1).and_then(Value::as_u64).unwrap_or(0) as usize;
                let all = self.sessions(false);
                let mut matches = all
                    .iter()
                    .filter(|s| {
                        s.provider == provider
                            && !s.archived
                            && (query.is_empty()
                                || s.title.to_lowercase().contains(&query)
                                || s.workspace.to_lowercase().contains(&query))
                    })
                    .skip(start);
                let rows: Vec<_> = matches.by_ref().take(PAGE).map(Self::public).collect();
                let next = matches.next().map(|_| start + rows.len());
                Ok(json!({"sessions":rows,"cursor":next}))
            }
            "harness-read" => {
                let s = self.find(arg(args, 0)?, arg(args, 1)?)?;
                Ok(json!({
                    "messages": self.messages(&s, args.get(3).and_then(Value::as_bool).unwrap_or(false))?,
                    "cursor": null
                }))
            }
            "locate" => Ok(Self::public(&self.find(arg(args, 0)?, arg(args, 1)?)?)),
            "harness-inspect" => {
                let provider = arg(args, 0)?;
                let id = arg(args, 1)?;
                let mut s = self.find(provider, id)?;
                // Refresh live status on every poll so the UI reflects running/background state immediately.
                let (_, claude_home, gemini_home) = self.homes();
                if provider == "claude" {
                    let live_map = read_claude_live_sessions(&claude_home);
                    if let Some((live, proc_info)) = live_map.get(id) {
                        s.live = Some(live.clone());
                        s.process = Some(proc_info.clone());
                    } else {
                        s.live = Some("unknown".into());
                        s.process = None;
                    }
                } else if provider == "antigravity" {
                    let mut found = None;
                    for folder in ["antigravity", "antigravity-cli", "antigravity-insiders"] {
                        let summaries = antigravity_db::read_summaries(&gemini_home.join(folder));
                        if let Some(r) = summaries.get(id) {
                            let st = antigravity_live_status(&r.status, r.not_fully_idle, r.killed);
                            let proc_val = if r.not_fully_idle || st == "working" {
                                Some(json!({
                                    "kind": if r.not_fully_idle && r.status == "CASCADE_RUN_STATUS_IDLE" { "background" } else { "interactive" },
                                    "alive": true,
                                    "state": r.status,
                                }))
                            } else {
                                None
                            };
                            found = Some((st.to_string(), proc_val));
                            break;
                        }
                    }
                    if let Some((st, proc_val)) = found {
                        s.live = Some(st);
                        s.process = proc_val;
                    }
                }
                let revision = fs::metadata(&s.file)
                    .ok()
                    .and_then(|m| {
                        let ts = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
                        Some(format!("{}:{ts}", m.len()))
                    });
                let live_str = s.live.clone().unwrap_or_else(|| "unknown".into());
                Ok(json!({
                    "session": Self::public(&s),
                    // The status poll must not parse or transfer the conversation.
                    // Keep the original behavior for clients without this flag.
                    "messages": if args.get(2).and_then(Value::as_bool) == Some(false) {
                        Vec::new()
                    } else {
                        self.messages(&s, false)?
                    },
                    "live": live_str,
                    "process": s.process,
                    "revision": revision,
                }))
            }
            "notebook" => self.notebook.handle(args),
            "note-connect" => self.notebook.connect(args),
            "note-history" => self.notebook.history(args),
            "session.reminder" => {
                let provider = arg(args, 0)?;
                let id = arg(args, 1)?;
                self.notebook.handle(&[
                    json!("reminder"),
                    json!({"provider": provider, "id": id}),
                    json!({}),
                ])
            }
            "session.announced" => {
                let provider = arg(args, 0)?;
                let id = arg(args, 1)?;
                let revision = args.get(2).and_then(Value::as_str).unwrap_or("");
                self.notebook.handle(&[
                    json!("announced"),
                    json!({"provider": provider, "id": id}),
                    json!({"revision": revision}),
                ])
            }
            "session.signals" | "session.alerts" => {
                let (_, claude_home, gemini_home) = self.homes();
                let mut signals = Vec::new();
                for (id, (live, proc_info)) in read_claude_live_sessions(&claude_home) {
                    if matches!(live.as_str(), "working" | "waiting" | "failed") {
                        signals.push(json!({"provider": "claude", "id": id, "live": live, "process": proc_info}));
                    }
                }
                for folder in ["antigravity", "antigravity-cli", "antigravity-insiders"] {
                    for (id, r) in antigravity_db::read_summaries(&gemini_home.join(folder)) {
                        let st = antigravity_live_status(&r.status, r.not_fully_idle, r.killed);
                        if matches!(st, "working" | "waiting" | "failed") {
                            signals.push(json!({
                                "provider": "antigravity",
                                "id": id,
                                "live": st,
                                "process": {
                                    "kind": if r.not_fully_idle && r.status == "CASCADE_RUN_STATUS_IDLE" { "background" } else { "interactive" },
                                    "alive": true,
                                    "state": r.status,
                                }
                            }));
                        }
                    }
                }
                if method == "session.alerts" {
                    Ok(self.alerts.update(&signals))
                } else {
                    Ok(json!(signals))
                }
            }
            "session.context" => Ok(json!({"items":[],"more":false,"incomplete":false})),
            "session.associations" => Ok(json!([])),
            "session.check" => Ok(json!({"changed":false})),
            "pet-selection" => Ok(Value::Null),
            "harness-change" => {
                Err("为避免破坏官方会话记录，归档和删除请在对应 Agent 官方界面完成。".into())
            }
            "codex-hooks" | "claude-hooks" | "antigravity-hooks" => {
                Ok(json!({"present":false,"changed":false,"message":"Hook 由官方 Agent 管理。"}))
            }
            "note-copy" | "harness-copy-ref" => {
                let text = args.first().and_then(Value::as_str).unwrap_or("");
                if !text.is_empty() {
                    copy_text_to_clipboard(text)?;
                }
                Ok(json!(true))
            }
            "note-copy-image" => {
                // args: [session, src, base64_png]
                let data = args
                    .get(2)
                    .and_then(Value::as_str)
                    .ok_or("缺少图片数据")?;
                if data.is_empty() {
                    return Err("图片数据为空".into());
                }
                if data.len() > 48 * 1024 * 1024 {
                    return Err("图片过大，无法复制".into());
                }
                copy_image_b64_to_clipboard(data)?;
                Ok(json!(true))
            }
            "open-project" => {
                let path = arg(args, 0)?;
                let target = args.get(1).and_then(Value::as_str).unwrap_or("files");
                open_project_target(path, target)?;
                Ok(json!(true))
            }
            "harness-open-link" => {
                let href = arg(args, 0)?;
                open_external_link(href)?;
                Ok(json!(true))
            }
            _ => Err(format!("Rust 后台暂未开放方法 {method}")),
        }
    }
}

impl Handler for Service {
    fn call(&mut self, m: &str, a: &[Value]) -> Result<Value> {
        let start = Instant::now();
        let res = self.handle(m, a);
        let duration = start.elapsed();
        let frequently = matches!(m, "harness-list" | "harness-inspect" | "session.signals" | "session.reminder")
            || (m == "note-connect" && matches!(a.first().and_then(Value::as_str), Some("status" | "list" | "peers")))
            || (m == "notebook" && matches!(a.first().and_then(Value::as_str), Some("get" | "summary" | "list" | "asset" | "reminder")));
        match &res {
            Err(e) => self.log(Level::Error, &format!("{m} ({} ms): {e}", duration.as_millis())),
            Ok(_) if duration > Duration::from_millis(500) => self.log(Level::Warn, &format!("{m} ({} ms)", duration.as_millis())),
            Ok(_) if !frequently => self.log(Level::Info, &format!("{m} ({} ms)", duration.as_millis())),
            _ => {}
        }
        res
    }
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b[8] == b'-'
        && b[13] == b'-'
        && b[18] == b'-'
        && b[23] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| matches!(i, 8 | 13 | 18 | 23) || c.is_ascii_hexdigit())
}

fn antigravity_live_status(status: &str, not_fully_idle: bool, killed: bool) -> &'static str {
    if killed {
        return "stopped";
    }
    let up = status.to_ascii_uppercase();
    if up.contains("WAIT") || up.contains("APPROVAL") || up.contains("INPUT") {
        return "waiting";
    }
    if up.contains("ERROR") || up.contains("FAIL") {
        return "failed";
    }
    if up.contains("RUNNING") || not_fully_idle {
        return "working";
    }
    if up.contains("IDLE") {
        return "idle";
    }
    "unknown"
}

fn read_claude_live_sessions(claude_home: &Path) -> HashMap<String, (String, Value)> {
    let mut out = HashMap::new();
    let Ok(rd) = fs::read_dir(claude_home.join("sessions")) else {
        return out;
    };
    for e in rd.flatten() {
        let p = e.path();
        if !p.is_file() || p.extension().is_none_or(|x| x != "json") {
            continue;
        }
        let Ok(raw) = fs::read(&p) else { continue };
        let Ok(v) = serde_json::from_slice::<Value>(&raw) else {
            continue;
        };
        let Some(sid) = v.get("sessionId").and_then(Value::as_str) else {
            continue;
        };
        if sid.is_empty() {
            continue;
        }
        let pid = v.get("pid").and_then(Value::as_u64).unwrap_or(0) as u32;
        let alive = pid > 0 && is_pid_alive(pid);
        let status = v.get("status").and_then(Value::as_str).unwrap_or("");
        let state = v.get("state").and_then(Value::as_str).unwrap_or("");
        let mut live = match status {
            "busy" | "working" => "working",
            "waiting" => "waiting",
            "idle" => "idle",
            _ => match state {
                "blocked" => "waiting",
                "done" => "done",
                "failed" => "failed",
                "stopped" => "stopped",
                "working" => "working",
                _ => "unknown",
            },
        };
        if !alive && matches!(live, "working" | "waiting") {
            live = "idle";
        }
        let kind = v.get("kind").and_then(Value::as_str).unwrap_or("interactive");
        let waiting_for = v.get("waitingFor").and_then(Value::as_str);
        let mut proc_info = json!({
            "kind": kind,
            "alive": alive,
            "state": if !state.is_empty() { state } else { status },
        });
        if let Some(wf) = waiting_for {
            proc_info["waitingFor"] = json!(wf);
        }
        out.insert(sid.to_string(), (live.to_string(), proc_info));
    }
    out
}

#[cfg(target_os = "windows")]
fn is_pid_alive(pid: u32) -> bool {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn GetExitCodeProcess(handle: *mut std::ffi::c_void, code: *mut u32) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(h, &mut code) != 0;
        CloseHandle(h);
        ok && code == STILL_ACTIVE
    }
}

#[cfg(not(target_os = "windows"))]
fn is_pid_alive(_pid: u32) -> bool {
    true
}

fn extract_user_request(s: &str) -> &str {
    if let Some(start) = s.find("<USER_REQUEST>") {
        let after = &s[start + "<USER_REQUEST>".len()..];
        if let Some(end) = after.find("</USER_REQUEST>") {
            return &after[..end];
        }
    }
    s
}

/// Remove XML-like system/metadata wrapper blocks so fallback session titles stay human-readable.
fn clean_title_text(raw: &str) -> String {
    let mut s = extract_user_request(raw).to_string();
    for tag in [
        "system-reminder",
        "session-mentions",
        "environment_context",
        "local-command-stdout",
        "local-command-stderr",
        "local-command-caveat",
        "command-name",
        "command-args",
        "command-message",
    ] {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        while let Some(start) = s.find(&open) {
            if let Some(rel_end) = s[start + open.len()..].find(&close) {
                let end = start + open.len() + rel_end + close.len();
                s.replace_range(start..end, " ");
            } else {
                s.truncate(start);
                break;
            }
        }
    }
    let cleaned = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.starts_with('<') && cleaned.len() > 24 {
        return String::new();
    }
    cleaned
}

fn parse_timestamp_ms(s: &str) -> Option<u64> {
    if let Ok(ts) = s.parse::<u64>() {
        return Some(ts);
    }
    // Minimal RFC 3339 parser for YYYY-MM-DDTHH:MM:SS(.fff)?Z
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let m: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    let hh: i64 = s[11..13].parse().ok()?;
    let mm: i64 = s[14..16].parse().ok()?;
    let ss: i64 = s[17..19].parse().ok()?;
    let days = days_from_civil(y, m, d);
    let secs = days.saturating_mul(86_400) + hh * 3_600 + mm * 60 + ss;
    if secs <= 0 {
        return None;
    }
    Some((secs as u64).saturating_mul(1000))
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn open_project_target(path: &str, target: &str) -> Result<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("项目路径为空".into());
    }
    let dir = Path::new(trimmed);
    if !dir.is_dir() {
        return Err(format!("项目目录不存在：{trimmed}"));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        match target {
            "files" => {
                Command::new("explorer.exe")
                    .arg(dir)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|e| format!("无法打开文件管理器：{e}"))?;
                return Ok(());
            }
            "terminal" => {
                let wt = Command::new("wt.exe")
                    .args(["-d", trimmed])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
                if wt.is_err() {
                    Command::new("cmd.exe")
                        .args(["/c", "start", "", "/d", trimmed, "cmd.exe"])
                        .creation_flags(CREATE_NO_WINDOW)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                        .map_err(|e| format!("无法打开终端：{e}"))?;
                }
                return Ok(());
            }
            "vscode" => {
                Command::new("cmd.exe")
                    .args(["/c", "code", trimmed])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|e| format!("无法打开 VS Code：{e}"))?;
                return Ok(());
            }
            _ => return Err(format!("不支持的打开方式：{target}")),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = target;
        Err("当前平台暂不支持此操作".into())
    }
}

fn open_external_link(href: &str) -> Result<()> {
    let trimmed = href.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("仅支持打开 http/https 链接".into());
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("链接包含非法字符".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(err)?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
        Err("当前平台暂不支持打开外链".into())
    }
}

fn copy_text_to_clipboard(text: &str) -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        use std::io::Write;
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let tmp = env::temp_dir().join(format!(
            "hmck-clip-{}.txt",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        {
            let mut f = fs::File::create(&tmp).map_err(err)?;
            f.write_all(text.as_bytes()).map_err(err)?;
        }
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $t = [IO.File]::ReadAllText('{}', [Text.Encoding]::UTF8); [System.Windows.Forms.Clipboard]::SetText($t)",
            tmp.to_string_lossy().replace('\'', "''")
        );
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .status()
            .map_err(err);
        let _ = fs::remove_file(&tmp);
        if !status?.success() {
            return Err("写入剪贴板失败".into());
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = text;
        Ok(())
    }
}

fn copy_image_b64_to_clipboard(b64_png: &str) -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let b64_path = env::temp_dir().join(format!("hmck-img-{stamp}.b64"));
        let png_path = env::temp_dir().join(format!("hmck-img-{stamp}.png"));
        let cleaned = b64_png
            .trim()
            .trim_start_matches("data:image/png;base64,");
        fs::write(&b64_path, cleaned.as_bytes()).map_err(err)?;
        let b64_esc = b64_path.to_string_lossy().replace('\'', "''");
        let png_esc = png_path.to_string_lossy().replace('\'', "''");
        let script = format!(
            "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \
             $raw = [Convert]::FromBase64String([IO.File]::ReadAllText('{b64_esc}').Trim()); \
             [IO.File]::WriteAllBytes('{png_esc}', $raw); \
             $img = [System.Drawing.Image]::FromFile('{png_esc}'); \
             try {{ [System.Windows.Forms.Clipboard]::SetImage($img) }} finally {{ $img.Dispose() }}"
        );
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(err);
        let _ = fs::remove_file(&b64_path);
        let _ = fs::remove_file(&png_path);
        let out = out?;
        if !out.status.success() {
            let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if msg.is_empty() {
                "复制图片到剪贴板失败".into()
            } else {
                format!("复制图片到剪贴板失败：{msg}")
            });
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = b64_png;
        Ok(())
    }
}

fn arg(a: &[Value], i: usize) -> Result<&str> {
    a.get(i)
        .and_then(Value::as_str)
        .ok_or_else(|| "参数无效".into())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
fn atomic_write<T: Serialize>(f: &Path, v: &T) -> Result<()> {
    let t = f.with_extension("json.tmp");
    fs::write(&t, serde_json::to_vec_pretty(v).map_err(err)?).map_err(err)?;
    fs::rename(t, f).map_err(err)
}

fn cli() -> Result<()> {
    let a: Vec<String> = env::args().skip(1).collect();
    if a.iter().any(|x| x == "--version") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if a.iter().any(|x| x == "--help") {
        println!("harness-sessions [list|read|notes] [--json]");
        return Ok(());
    }
    let mut s = Service::new()?;
    let out = match a.first().map(String::as_str).unwrap_or("list") {
        "list" => s.handle("harness-list", &[])?,
        "notes" => s.handle("notebook", &[json!("list")])?,
        "read" => s.handle(
            "harness-read",
            &[
                json!(a.get(1).ok_or("缺少 provider")?),
                json!(a.get(2).ok_or("缺少 id")?),
            ],
        )?,
        _ => return Err("未知命令。使用 --help 查看用法。".into()),
    };
    println!(
        "{}",
        serde_json::to_string_pretty(&out).map_err(err)?
    );
    Ok(())
}

fn main() {
    let res = if env::args().len() > 1 {
        cli()
    } else {
        Service::new().and_then(|s| {
            s.notebook.start_connect()?;
            run(ID, s)
        })
    };
    if let Err(e) = res {
        eprintln!("{e}");
        std::process::exit(1)
    }
}

#[cfg(test)]
mod p1_tests {
    use super::*;

    #[test]
    fn imported_preferences_survive_native_round_trip_and_respect_local_edits() {
        let mut imported = json!({
            "finalOnly": false, "listView": "recent",
            "noteAutoSort": false, "showSessionContent": false,
            "notePin": {"enabled":true,"pendingOnly":true,"onePerNote":true}
        });
        let prefs = Settings::decode(&serde_json::to_vec(&imported).unwrap()).unwrap();
        assert!(!prefs.final_only && !prefs.note_auto_sort && !prefs.session_content_default);
        assert_eq!(prefs.list_view, "recent");
        assert!(prefs.note_pin.enabled && prefs.note_pin.one_per_note && prefs.note_pin.pending_only);
        let stored = serde_json::to_value(&prefs).unwrap();
        assert_eq!(stored["note_pin"], imported["notePin"]);
        assert!(stored.get("listView").is_none());
        assert_eq!(stored["list_view"], "recent");
        let again = Settings::decode(&serde_json::to_vec(&stored).unwrap()).unwrap();
        assert_eq!(serde_json::to_value(&again).unwrap(), stored);

        imported["final_only"] = json!(true);
        imported["list_view"] = json!("projects");
        imported["hidden_sessions"] = json!(["codex:example"]);
        let local = Settings::decode(&serde_json::to_vec(&imported).unwrap()).unwrap();
        assert!(local.final_only && local.note_pin.enabled);
        assert_eq!(local.list_view, "projects");
        assert_eq!(local.hidden_sessions, ["codex:example"]);
    }

    #[test]
    fn codex_source_and_confirmed_empty_rows_obey_opt_in() {
        let fixture = env::temp_dir().join(format!("harness-session-metadata-{}.jsonl", std::process::id()));
        fs::write(&fixture, concat!(
            r#"{"type":"session_meta","payload":{"id":"child","source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}}}"#,
            "\n", r#"{"type":"response_item","payload":{"type":"message","role":"user"}}"#,
        )).unwrap();
        let child = Service::session_from(fixture.clone(), "codex", None).unwrap();
        assert_eq!(child.parent_id.as_deref(), Some("parent"));
        assert!(!child.empty);
        let mut settings: Settings = serde_json::from_value(json!({})).unwrap();
        assert!(!settings.is_hidden(&child));
        settings.auto_hide.sub_sessions = true;
        assert!(settings.is_hidden(&child));

        fs::write(&fixture, r#"{"type":"session_meta","payload":{"id":"placeholder"}}"#).unwrap();
        let empty = Service::session_from(fixture.clone(), "codex", None).unwrap();
        assert!(empty.empty);
        assert!(!settings.is_hidden(&empty));
        settings.auto_hide.empty = true;
        assert!(settings.is_hidden(&empty));
        fs::write(&fixture, "{partial").unwrap();
        assert!(!Service::session_from(fixture.clone(), "codex", None).unwrap().empty);
        fs::remove_file(fixture).unwrap();
    }

    #[test]
    fn diagnostics_omits_hidden_ids_and_logs_only_non_polling_successes() {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = env::temp_dir().join(format!("harness-diagnostics-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir_all(&dir).unwrap();
        let settings = Settings { hidden_sessions: vec!["codex:sample-hidden-session".into()], ..Settings::default() };
        let mut service = Service { alerts: alerts::Alerts::default(), dir:dir.clone(),settings,notebook:Notebook::new(&dir),cache:Some((Instant::now(),vec![],vec![])) };
        service.call("notebook", &[json!("get"),json!({"provider":"codex","id":"fixture"})]).unwrap();
        assert!(!dir.join("debug.log").exists());
        service.call("mode", &[]).unwrap();
        let data = service.call("diagnostics", &[]).unwrap();
        assert_eq!(data["providers"]["codex"], 0);
        assert!(data["settings"].get("hidden_sessions").is_none());
        assert_eq!(data["logs"].as_array().unwrap().len(), 1);
        assert!(!data.to_string().contains("sample-hidden-session"));
        fs::remove_dir_all(dir).unwrap();
    }
}
