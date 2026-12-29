use std::collections::HashMap;
use std::path::Path;

#[derive(Clone, Debug, Default)]
pub struct SummaryRow {
    pub title: String,
    pub preview: String,
    pub workspace_uris: String,
    pub last_modified_time: String,
    pub project_id: String,
    pub parent_conversation_id: String,
    pub agent_name: String,
    pub step_count: i64,
    pub status: String,
    pub not_fully_idle: bool,
    pub killed: bool,
}

#[derive(Clone, Debug, Default)]
pub struct CodexThreadRow {
    pub title: String,
    pub name: String,
    pub first_user_message: String,
    pub cwd: String,
    pub parent_id: String,
    pub model: String,
    pub updated_at_ms: i64,
    pub archived: bool,
}

pub fn read_summaries(root: &Path) -> HashMap<String, SummaryRow> {
    let db_path = root.join("conversation_summaries.db");
    if !db_path.is_file() {
        return HashMap::new();
    }
    read_summaries_platform(&db_path)
}

pub fn read_codex_threads(codex_home: &Path) -> HashMap<String, CodexThreadRow> {
    let db_path = codex_home.join("state_5.sqlite");
    if !db_path.is_file() {
        return HashMap::new();
    }
    read_codex_threads_platform(&db_path)
}

#[cfg(target_os = "windows")]
fn read_summaries_platform(db_path: &Path) -> HashMap<String, SummaryRow> {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::ptr;

    const SQLITE_OK: c_int = 0;
    const SQLITE_ROW: c_int = 100;
    const SQLITE_OPEN_READONLY: c_int = 0x0000_0001;
    const SQLITE_OPEN_NOMUTEX: c_int = 0x0000_8000;

    #[cfg_attr(target_env = "gnu", link(name = "winsqlite3", kind = "raw-dylib"))]
    #[cfg_attr(not(target_env = "gnu"), link(name = "winsqlite3"))]
    extern "C" {
        fn sqlite3_open_v2(
            filename: *const c_char,
            pp_db: *mut *mut c_void,
            flags: c_int,
            z_vfs: *const c_char,
        ) -> c_int;
        fn sqlite3_busy_timeout(db: *mut c_void, ms: c_int) -> c_int;
        fn sqlite3_prepare_v2(
            db: *mut c_void,
            z_sql: *const c_char,
            n_byte: c_int,
            pp_stmt: *mut *mut c_void,
            pz_tail: *mut *const c_char,
        ) -> c_int;
        fn sqlite3_step(stmt: *mut c_void) -> c_int;
        fn sqlite3_column_text(stmt: *mut c_void, col: c_int) -> *const c_char;
        fn sqlite3_column_int64(stmt: *mut c_void, col: c_int) -> i64;
        fn sqlite3_finalize(stmt: *mut c_void) -> c_int;
        fn sqlite3_close(db: *mut c_void) -> c_int;
    }

    unsafe fn col_text(stmt: *mut c_void, col: c_int) -> String {
        let ptr = sqlite3_column_text(stmt, col);
        if ptr.is_null() {
            String::new()
        } else {
            CStr::from_ptr(ptr).to_string_lossy().into_owned()
        }
    }

    let mut out = HashMap::new();
    let Ok(c_path) = CString::new(db_path.to_string_lossy().as_bytes()) else {
        return out;
    };

    unsafe {
        let mut db: *mut c_void = ptr::null_mut();
        if sqlite3_open_v2(
            c_path.as_ptr(),
            &mut db,
            SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX,
            ptr::null(),
        ) != SQLITE_OK
            || db.is_null()
        {
            if !db.is_null() {
                sqlite3_close(db);
            }
            return out;
        }
        sqlite3_busy_timeout(db, 1000);

        // Probe available columns to stay compatible with older schemas.
        let mut cols = std::collections::HashSet::new();
        let pragma = CString::new("PRAGMA table_info(conversation_summaries)").unwrap();
        let mut p_stmt: *mut c_void = ptr::null_mut();
        if sqlite3_prepare_v2(db, pragma.as_ptr(), -1, &mut p_stmt, ptr::null_mut()) == SQLITE_OK
            && !p_stmt.is_null()
        {
            while sqlite3_step(p_stmt) == SQLITE_ROW {
                cols.insert(col_text(p_stmt, 1));
            }
            sqlite3_finalize(p_stmt);
        }

        let pick = |name: &'static str| -> &'static str {
            if cols.contains(name) {
                name
            } else {
                "''"
            }
        };
        let pick_num = |name: &'static str| -> &'static str {
            if cols.contains(name) {
                name
            } else {
                "0"
            }
        };
        let sql = format!(
            "SELECT conversation_id, {}, substr({},1,160), {}, {}, {}, {}, {}, {}, {}, {}, {}, {} FROM conversation_summaries",
            pick("title"),
            if cols.contains("preview") { "preview" } else { "''" },
            pick("workspace_uris"),
            pick("last_modified_time"),
            pick("project_id"),
            pick("parent_conversation_id"),
            pick("agent_name"),
            pick_num("nesting_depth"),
            pick_num("step_count"),
            pick("status"),
            pick_num("not_fully_idle"),
            pick_num("killed"),
        );
        let Ok(c_sql) = CString::new(sql) else {
            sqlite3_close(db);
            return out;
        };

        let mut stmt: *mut c_void = ptr::null_mut();
        if sqlite3_prepare_v2(db, c_sql.as_ptr(), -1, &mut stmt, ptr::null_mut()) == SQLITE_OK
            && !stmt.is_null()
        {
            while sqlite3_step(stmt) == SQLITE_ROW {
                let id = col_text(stmt, 0);
                if id.is_empty() {
                    continue;
                }
                let row = SummaryRow {
                    title: col_text(stmt, 1),
                    preview: col_text(stmt, 2),
                    workspace_uris: col_text(stmt, 3),
                    last_modified_time: col_text(stmt, 4),
                    project_id: col_text(stmt, 5),
                    parent_conversation_id: col_text(stmt, 6),
                    agent_name: col_text(stmt, 7),
                    step_count: sqlite3_column_int64(stmt, 9),
                    status: col_text(stmt, 10),
                    not_fully_idle: sqlite3_column_int64(stmt, 11) != 0,
                    killed: sqlite3_column_int64(stmt, 12) != 0,
                };
                out.insert(id, row);
            }
            sqlite3_finalize(stmt);
        }
        sqlite3_close(db);
    }

    out
}

#[cfg(target_os = "windows")]
fn read_codex_threads_platform(db_path: &Path) -> HashMap<String, CodexThreadRow> {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::ptr;

    const SQLITE_OK: c_int = 0;
    const SQLITE_ROW: c_int = 100;
    const SQLITE_OPEN_READONLY: c_int = 0x0000_0001;
    const SQLITE_OPEN_NOMUTEX: c_int = 0x0000_8000;

    #[cfg_attr(target_env = "gnu", link(name = "winsqlite3", kind = "raw-dylib"))]
    #[cfg_attr(not(target_env = "gnu"), link(name = "winsqlite3"))]
    extern "C" {
        fn sqlite3_open_v2(
            filename: *const c_char,
            pp_db: *mut *mut c_void,
            flags: c_int,
            z_vfs: *const c_char,
        ) -> c_int;
        fn sqlite3_busy_timeout(db: *mut c_void, ms: c_int) -> c_int;
        fn sqlite3_prepare_v2(
            db: *mut c_void,
            z_sql: *const c_char,
            n_byte: c_int,
            pp_stmt: *mut *mut c_void,
            pz_tail: *mut *const c_char,
        ) -> c_int;
        fn sqlite3_step(stmt: *mut c_void) -> c_int;
        fn sqlite3_column_text(stmt: *mut c_void, col: c_int) -> *const c_char;
        fn sqlite3_column_int64(stmt: *mut c_void, col: c_int) -> i64;
        fn sqlite3_finalize(stmt: *mut c_void) -> c_int;
        fn sqlite3_close(db: *mut c_void) -> c_int;
    }

    unsafe fn col_text(stmt: *mut c_void, col: c_int) -> String {
        let ptr = sqlite3_column_text(stmt, col);
        if ptr.is_null() {
            String::new()
        } else {
            CStr::from_ptr(ptr).to_string_lossy().into_owned()
        }
    }

    let mut out = HashMap::new();
    let Ok(c_path) = CString::new(db_path.to_string_lossy().as_bytes()) else {
        return out;
    };

    unsafe {
        let mut db: *mut c_void = ptr::null_mut();
        if sqlite3_open_v2(
            c_path.as_ptr(),
            &mut db,
            SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX,
            ptr::null(),
        ) != SQLITE_OK
            || db.is_null()
        {
            if !db.is_null() {
                sqlite3_close(db);
            }
            return out;
        }
        sqlite3_busy_timeout(db, 1000);

        let mut cols = std::collections::HashSet::new();
        let pragma = CString::new("PRAGMA table_info(threads)").unwrap();
        let mut p_stmt: *mut c_void = ptr::null_mut();
        if sqlite3_prepare_v2(db, pragma.as_ptr(), -1, &mut p_stmt, ptr::null_mut()) == SQLITE_OK
            && !p_stmt.is_null()
        {
            while sqlite3_step(p_stmt) == SQLITE_ROW {
                cols.insert(col_text(p_stmt, 1));
            }
            sqlite3_finalize(p_stmt);
        }

        let pick = |name: &'static str| -> &'static str {
            if cols.contains(name) { name } else { "''" }
        };
        let pick_num = |name: &'static str| -> &'static str {
            if cols.contains(name) { name } else { "0" }
        };
        let sql = format!(
            "SELECT id, {}, {}, substr({},1,240), {}, {}, {}, {}, {} FROM threads",
            pick("title"),
            pick("name"),
            if cols.contains("first_user_message") { "first_user_message" } else { "''" },
            pick("cwd"),
            pick("attached_thread_parent_id"),
            pick_num("updated_at_ms"),
            pick_num("archived"),
            pick("model"),
        );
        let Ok(c_sql) = CString::new(sql) else {
            sqlite3_close(db);
            return out;
        };

        let mut stmt: *mut c_void = ptr::null_mut();
        if sqlite3_prepare_v2(db, c_sql.as_ptr(), -1, &mut stmt, ptr::null_mut()) == SQLITE_OK
            && !stmt.is_null()
        {
            while sqlite3_step(stmt) == SQLITE_ROW {
                let id = col_text(stmt, 0);
                if id.is_empty() {
                    continue;
                }
                let cwd = col_text(stmt, 4)
                    .trim_start_matches("\\\\?\\")
                    .to_string();
                out.insert(
                    id,
                    CodexThreadRow {
                        title: col_text(stmt, 1),
                        name: col_text(stmt, 2),
                        first_user_message: col_text(stmt, 3),
                        cwd,
                        parent_id: col_text(stmt, 5),
                        model: col_text(stmt, 8),
                        updated_at_ms: sqlite3_column_int64(stmt, 6),
                        archived: sqlite3_column_int64(stmt, 7) != 0,
                    },
                );
            }
            sqlite3_finalize(stmt);
        }
        sqlite3_close(db);
    }

    out
}

#[cfg(not(target_os = "windows"))]
fn read_summaries_platform(_db_path: &Path) -> HashMap<String, SummaryRow> {
    HashMap::new()
}

#[cfg(not(target_os = "windows"))]
fn read_codex_threads_platform(_db_path: &Path) -> HashMap<String, CodexThreadRow> {
    HashMap::new()
}

/// Decode a `file://` URI (e.g. `file:///c%3A/2-code/hmck`) into a local path.
pub fn decode_file_uri(uri: &str) -> String {
    let Some(rest) = uri.strip_prefix("file:///") else {
        return String::new();
    };
    let decoded = percent_decode(rest);
    if cfg!(windows) {
        decoded.replace('/', "\\")
    } else {
        format!("/{decoded}")
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
