use harness_native_plugin::{run, Handler, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const ID: &str = "harness-sessions";
const PAGE: usize = 40;
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct Settings {
    #[serde(default = "default_final")]
    final_only: bool,
    #[serde(default = "default_view")]
    list_view: String,
    #[serde(default)]
    note_auto_sort: bool,
}
fn default_final() -> bool {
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
            Ok(d) => serde_json::from_slice(&d).map_err(err)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let v = Settings::default();
                atomic_write(&file, &v)?;
                v
            }
            Err(e) => return Err(err(e)),
        };
        Ok(Self { dir, settings })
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
    fn session_from(file: PathBuf, provider: &str) -> Option<Session> {
        let meta = fs::metadata(&file).ok()?;
        let bytes = Self::bytes(&file).ok()?;
        let mut id = file
            .file_stem()?
            .to_string_lossy()
            .trim_end_matches(".jsonl")
            .to_string();
        let mut title = String::new();
        let mut workspace = String::new();
        let mut updated = meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        for line in bytes.split(|b| *b == b'\n').take(20000) {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            let payload = v.get("payload").unwrap_or(&v);
            if let Some(x) = payload.get("id").and_then(Value::as_str) {
                if provider == "codex" {
                    id = x.into()
                }
            }
            if workspace.is_empty() {
                workspace = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .or_else(|| v.get("cwd").and_then(Value::as_str))
                    .unwrap_or("")
                    .into()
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
                if title.is_empty()
                    && provider == "codex"
                    && payload.get("type").and_then(Value::as_str) == Some("userMessage")
                {
                    title = Self::text(payload.get("content").unwrap_or(&Value::Null))
                        .trim()
                        .replace(['\r', '\n'], " ")
                }
            }
            if let Some(t) = v.get("timestamp").and_then(Value::as_str) {
                if let Ok(ts) = t.parse::<u64>() {
                    updated = updated.max(ts)
                }
            }
            if let Some(t) = payload.get("timestamp").and_then(Value::as_str) {
                if let Ok(ts) = t.parse::<u64>() {
                    updated = updated.max(ts)
                }
            }
        }
        if title.is_empty() {
            title = "未命名会话".into()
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
    fn list_sessions(&self) -> Vec<Session> {
        let (codex, claude, gemini) = self.homes();
        let mut out = Vec::new();
        for p in Self::files(&codex.join("sessions"), false)
            .into_iter()
            .chain(Self::files(&codex.join("archived_sessions"), false))
        {
            if let Some(mut s) = Self::session_from(p, "codex") {
                s.archived = s.file.to_string_lossy().contains("archived_sessions");
                out.push(s)
            }
        }
        for p in Self::files(&codex.join("sessions"), true)
            .into_iter()
            .chain(Self::files(&codex.join("archived_sessions"), true))
        {
            if let Some(mut s) = Self::session_from(p, "codex") {
                s.archived = s.file.to_string_lossy().contains("archived_sessions");
                if !out.iter().any(|x| x.id == s.id) {
                    out.push(s)
                }
            }
        }
        for p in Self::files(&claude.join("projects"), false) {
            if let Some(s) = Self::session_from(p, "claude") {
                out.push(s)
            }
        }
        for folder in ["antigravity", "antigravity-cli", "antigravity-insiders"] {
            for p in Self::files(&gemini.join(folder).join("brain"), false) {
                if let Some(s) = Self::session_from(p, "antigravity") {
                    out.push(s)
                }
            }
        }
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let mut seen = std::collections::HashSet::new();
        out.retain(|x| seen.insert(format!("{}:{}", x.provider, x.id)));
        out
    }
    fn public(s: &Session) -> Value {
        json!({"id":s.id,"title":s.title,"workspace":s.workspace,"updatedAt":s.updated_at,"archived":s.archived,"provider":s.provider})
    }
    fn provider(&self, id: &str, all: &[Session]) -> Value {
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
        let mut projects = Vec::new();
        for s in &rows {
            let root = s["workspace"].as_str().unwrap_or("");
            if !root.is_empty() && !projects.iter().any(|x: &Value| x["name"] == root) {
                projects.push(json!({"id":root,"name":Path::new(root).file_name().and_then(|x|x.to_str()).unwrap_or(root),"roots":[root]}))
            }
        }
        json!({"id":id,"name":name,"status":"ready","sessions":rows,"projects":projects,"cursor":null})
    }
    fn find(&self, provider: &str, id: &str) -> Result<Session> {
        self.list_sessions()
            .into_iter()
            .find(|s| s.provider == provider && s.id == id)
            .ok_or_else(|| "找不到该会话。请刷新列表。".into())
    }
    fn messages(&self, s: &Session, final_only: bool) -> Result<Vec<Value>> {
        let data = Self::bytes(&s.file)?;
        let mut out = Vec::new();
        for line in data.split(|b| *b == b'\n') {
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
                let text = Self::text(content).trim().to_string();
                if !text.is_empty() {
                    out.push(json!({"role":role,"blocks":[{"text":text}]}))
                }
            }
        }
        if final_only {
            out.retain(|x| x["role"] == "user" || x["role"] == "assistant")
        }
        if out.len() > PAGE {
            out = out.split_off(out.len() - PAGE)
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
            "note-auto-sort" => Ok(json!(true)),
            "note-pin" => Ok(json!({"enabled":false,"pendingOnly":false,"onePerNote":false})),
            "session-content-default" => Ok(json!(true)),
            "harness-list" => {
                let all = self.list_sessions();
                Ok(
                    json!({"providers":[self.provider("codex",&all),self.provider("claude",&all),self.provider("antigravity",&all)]}),
                )
            }
            "harness-recent" => {
                let all = self.list_sessions();
                Ok(
                    json!({"sessions":all.into_iter().filter(|s|!s.archived).take(PAGE).map(|s|Self::public(&s)).collect::<Vec<_>>(),"cursor":null}),
                )
            }
            "harness-overview" => {
                let all = self.list_sessions();
                Ok(
                    json!({"total":all.iter().filter(|s|!s.archived).count(),"providers":["codex","claude","antigravity"]}),
                )
            }
            "harness-more" => {
                let provider = arg(args, 0)?;
                let query = args
                    .get(2)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_lowercase();
                let start = args.get(1).and_then(Value::as_u64).unwrap_or(0) as usize;
                let all = self.list_sessions();
                let rows = all
                    .into_iter()
                    .filter(|s| {
                        s.provider == provider
                            && !s.archived
                            && (query.is_empty()
                                || s.title.to_lowercase().contains(&query)
                                || s.workspace.to_lowercase().contains(&query))
                    })
                    .skip(start)
                    .take(PAGE)
                    .map(|s| Self::public(&s))
                    .collect::<Vec<_>>();
                Ok(json!({"sessions":rows,"cursor":null}))
            }
            "harness-read" => {
                let s = self.find(arg(args, 0)?, arg(args, 1)?)?;
                Ok(
                    json!({"messages":self.messages(&s,args.get(3).and_then(Value::as_bool).unwrap_or(false))?,"cursor":null}),
                )
            }
            "locate" => Ok(Self::public(&self.find(arg(args, 0)?, arg(args, 1)?)?)),
            "harness-inspect" => {
                let s = self.find(arg(args, 0)?, arg(args, 1)?)?;
                Ok(json!({"session":Self::public(&s),"messages":self.messages(&s,false)?}))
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
            "notebook" => Ok(json!({"markdown":"","tasks":[]})),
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
        println!("2.0.0-beta.4");
        return Ok(());
    }
    if a.iter().any(|x| x == "--help") {
        println!("harness-sessions [list|read] [--json]");
        return Ok(());
    }
    let s = Service::new()?;
    let all = s.list_sessions();
    let value = json!({"sessions":all.iter().filter(|x|!x.archived).map(Service::public).collect::<Vec<_>>()});
    if a.iter().any(|x| x == "--json") {
        println!("{}", serde_json::to_string(&value).map_err(err)?)
    } else {
        println!(
            "Harness Sessions\n{}",
            serde_json::to_string_pretty(&value).map_err(err)?
        )
    }
    Ok(())
}
fn main() {
    let r = if env::args().len() > 1 {
        cli()
    } else {
        Service::new().and_then(|s| run(ID, s))
    };
    if let Err(e) = r {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
