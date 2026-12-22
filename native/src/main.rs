mod notebook;
mod sha256;

use harness_native_plugin::{run, Handler, Result};
use notebook::Notebook;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant, UNIX_EPOCH},
};

const ID: &str = "harness-sessions";
const PAGE: usize = 40;
const HEADER_BYTES: u64 = 64 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Settings {
    #[serde(default = "default_final")]
    final_only: bool,
    #[serde(default = "default_view")]
    list_view: String,
    #[serde(default = "default_true")]
    note_auto_sort: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            final_only: true,
            list_view: default_view(),
            note_auto_sort: true,
        }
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
    #[serde(skip)]
    file: PathBuf,
}

struct Service {
    dir: PathBuf,
    settings: Settings,
    notebook: Notebook,
    cache: Option<(Instant, Vec<Session>)>,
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
            Ok(d) => serde_json::from_slice(&d).unwrap_or_default(),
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
        })
    }
    fn save(&self) -> Result<()> {
        atomic_write(&self.dir.join("settings.json"), &self.settings)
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
    /// Directly locate Antigravity transcript logs without walking artifacts/scratch.
    fn antigravity_files(gemini: &Path) -> Vec<(String, PathBuf)> {
        let mut out = Vec::new();
        for folder in ["antigravity", "antigravity-cli", "antigravity-insiders"] {
            let brain = gemini.join(folder).join("brain");
            let Ok(rd) = fs::read_dir(&brain) else {
                continue;
            };
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if !is_uuid(&name) {
                    continue;
                }
                let logs = e.path().join(".system_generated").join("logs");
                for candidate in ["transcript.jsonl", "transcript_full.jsonl"] {
                    let file = logs.join(candidate);
                    if let Ok(m) = fs::metadata(&file) {
                        if m.is_file() && m.len() > 0 {
                            out.push((name, file));
                            break;
                        }
                    }
                }
            }
        }
        out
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
        let mut workspace = String::new();
        let mut updated = meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        for line in bytes.split(|b| *b == b'\n').take(120) {
            if line.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            let payload = v.get("payload").unwrap_or(&v);
            if provider == "codex" {
                if let Some(x) = payload.get("id").and_then(Value::as_str) {
                    if !x.is_empty() && is_uuid(x) {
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
                    let kind = payload
                        .get("type")
                        .and_then(Value::as_str)
                        .or_else(|| v.get("type").and_then(Value::as_str))
                        .unwrap_or("");
                    if (provider == "codex" && kind == "userMessage")
                        || (provider == "claude" && kind == "user")
                        || (provider == "antigravity" && kind == "USER_INPUT")
                    {
                        let raw = if provider == "claude" {
                            v.get("message")
                                .and_then(|m| m.get("content"))
                                .map(Self::text)
                                .unwrap_or_default()
                        } else {
                            Self::text(payload.get("content").unwrap_or(&Value::Null))
                        };
                        let cleaned = extract_user_request(&raw)
                            .trim()
                            .replace(['\r', '\n'], " ");
                        if !cleaned.is_empty() && !cleaned.starts_with("<environment_context>") {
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
            if !id.is_empty() && !workspace.is_empty() && !title.is_empty() {
                break;
            }
        }
        if title.is_empty() {
            title = "未命名会话".into();
        }
        Some(Session {
            id,
            title: clip(&title, 160),
            workspace,
            provider: provider.into(),
            updated_at: updated,
            archived: false,
            file,
        })
    }
    fn scan_sessions(&self) -> Vec<Session> {
        let (codex, claude, gemini) = self.homes();
        let mut out = Vec::new();
        for (dir, archived) in [
            (codex.join("sessions"), false),
            (codex.join("archived_sessions"), true),
        ] {
            for p in Self::files(&dir, false) {
                if let Some(mut s) = Self::session_from(p, "codex", None) {
                    s.archived = archived;
                    out.push(s);
                }
            }
            for p in Self::files(&dir, true) {
                if let Some(mut s) = Self::session_from(p, "codex", None) {
                    s.archived = archived;
                    out.push(s);
                }
            }
        }
        for p in Self::files(&claude.join("projects"), false) {
            if let Some(s) = Self::session_from(p, "claude", None) {
                out.push(s);
            }
        }
        for (id, p) in Self::antigravity_files(&gemini) {
            if let Some(s) = Self::session_from(p, "antigravity", Some(id)) {
                out.push(s);
            }
        }
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let mut seen = std::collections::HashSet::new();
        out.retain(|x| seen.insert(format!("{}:{}", x.provider, x.id)));
        out
    }
    fn sessions(&mut self, force_refresh: bool) -> &[Session] {
        let expired = self
            .cache
            .as_ref()
            .map(|(t, _)| t.elapsed() >= CACHE_TTL)
            .unwrap_or(true);
        if force_refresh || expired {
            let list = self.scan_sessions();
            self.cache = Some((Instant::now(), list));
        }
        &self.cache.as_ref().unwrap().1
    }
    fn public(s: &Session) -> Value {
        json!({"id":s.id,"title":s.title,"workspace":s.workspace,"updatedAt":s.updated_at,"archived":s.archived,"provider":s.provider})
    }
    fn provider(id: &str, all: &[Session]) -> Value {
        let name = match id {
            "codex" => "Codex",
            "claude" => "Claude Code",
            _ => "Antigravity",
        };
        let rows = all
            .iter()
            .filter(|x| x.provider == id && !x.archived)
            .map(Self::public)
            .collect::<Vec<_>>();
        let mut projects: Vec<Value> = Vec::new();
        for s in &rows {
            let root = s["workspace"].as_str().unwrap_or("");
            if !root.is_empty() && !projects.iter().any(|x| x["id"] == root) {
                projects.push(json!({
                    "id": root,
                    "name": Path::new(root).file_name().and_then(|x| x.to_str()).unwrap_or(root),
                    "roots": [root]
                }));
            }
        }
        json!({"id":id,"name":name,"status":"ready","sessions":rows,"projects":projects,"cursor":null})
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
            "note-pin" => Ok(json!({"enabled":false,"pendingOnly":false,"onePerNote":false})),
            "session-content-default" => Ok(json!(true)),
            "harness-list" => {
                let all = self.sessions(true);
                Ok(json!({
                    "providers": [
                        Self::provider("codex", all),
                        Self::provider("claude", all),
                        Self::provider("antigravity", all),
                    ]
                }))
            }
            "harness-recent" => {
                let all = self.sessions(false);
                Ok(json!({
                    "sessions": all.iter().filter(|s| !s.archived).take(PAGE).map(Self::public).collect::<Vec<_>>(),
                    "cursor": null
                }))
            }
            "harness-overview" => {
                let all = self.sessions(false);
                Ok(json!({
                    "total": all.iter().filter(|s| !s.archived).count(),
                    "providers": ["codex", "claude", "antigravity"]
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
                let rows = all
                    .iter()
                    .filter(|s| {
                        s.provider == provider
                            && !s.archived
                            && (query.is_empty()
                                || s.title.to_lowercase().contains(&query)
                                || s.workspace.to_lowercase().contains(&query))
                    })
                    .skip(start)
                    .take(PAGE)
                    .map(Self::public)
                    .collect::<Vec<_>>();
                Ok(json!({"sessions":rows,"cursor":null}))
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
                let s = self.find(arg(args, 0)?, arg(args, 1)?)?;
                Ok(json!({"session":Self::public(&s),"messages":self.messages(&s,false)?}))
            }
            "notebook" => self.notebook.handle(args),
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
            "session.signals" => Ok(json!([])),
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
            "note-copy" | "note-copy-image" | "harness-copy-ref" => Ok(json!(true)),
            "open-project" | "harness-open-link" => Ok(json!(true)),
            _ => Err(format!("Rust 后台暂未开放方法 {method}")),
        }
    }
}

impl Handler for Service {
    fn call(&mut self, m: &str, a: &[Value]) -> Result<Value> {
        self.handle(m, a)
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

fn extract_user_request(s: &str) -> &str {
    if let Some(start) = s.find("<USER_REQUEST>") {
        let after = &s[start + "<USER_REQUEST>".len()..];
        if let Some(end) = after.find("</USER_REQUEST>") {
            return &after[..end];
        }
    }
    s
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
    Some(((days * 86_400 + hh * 3_600 + mm * 60 + ss) as u64).saturating_mul(1000))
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
        println!("2.0.1");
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
        Service::new().and_then(|s| run(ID, s))
    };
    if let Err(e) = res {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
