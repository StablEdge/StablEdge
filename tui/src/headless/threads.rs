//! 工作区目录 → 新对话（对齐稿 v1.1 §2.1）：
//! - ACP `session/new{cwd}`、exec `--cwd`：`workspaces.open{path}` 登记成项目，再 `threads.create{workspace}`；
//! - exec 不给 `--cwd`：当前目录已经是登记过的本机项目才放进去，否则开在默认位置，不登记、不写任何文件。
//!
//! 路径比较：能解析就先解析成真实路径，Windows 上去掉 `\\?\`、统一分隔符、不分大小写，去掉末尾分隔符。

use std::path::{Path, PathBuf};
use std::time::Instant;

use serde_json::{json, Value};

use super::client::{CallError, Inbound};
use super::codes::BAD_REPLY_CODE;
use super::connect::Connection;
use crate::msg::RemoteError;
use crate::protocol::methods;

const UUID_FIELD: &str = "uuid";
const PATH_FIELD: &str = "path";
const KIND_FIELD: &str = "kind";
const ID_FIELD: &str = "id";
const WORKSPACE_UUID_FIELD: &str = "workspace_uuid";
const WORKSPACE_PARAM: &str = "workspace";
/// 只有本机目录的项目能按路径对上。
const KIND_LOCAL: &str = "local";
#[cfg(windows)]
const VERBATIM_PREFIX: &str = r"\\?\";

/// 新对话放哪。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place<'a> {
    /// 登记这个目录（已登记的宿主照样回它的 uuid）。
    Register(&'a Path),
    /// 这个目录已经是项目才放进去，否则默认位置。
    IfRegistered(&'a Path),
}

/// 新建的对话。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewThread {
    pub thread_id: String,
    pub workspace_uuid: Option<String>,
}

/// 相对路径按当前目录补成绝对路径（不要求存在）。
pub fn absolute(path: &Path) -> PathBuf {
    if path.is_absolute() {
        return path.to_path_buf();
    }
    std::env::current_dir()
        .map(|dir| dir.join(path))
        .unwrap_or_else(|_| path.to_path_buf())
}

/// 比较用的路径串。
pub fn normalize(path: &Path) -> String {
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = real.to_string_lossy().into_owned();
    #[cfg(windows)]
    let text = text
        .strip_prefix(VERBATIM_PREFIX)
        .map(str::to_owned)
        .unwrap_or(text)
        .replace('/', "\\")
        .to_lowercase();
    let trimmed = text.trim_end_matches(std::path::MAIN_SEPARATOR);
    if trimmed.is_empty() {
        text
    } else {
        trimmed.to_owned()
    }
}

/// `workspaces.list` 里和 `dir` 是同一个目录的本机项目。
pub fn match_workspace(list: &Value, dir: &Path) -> Option<String> {
    let want = normalize(dir);
    list.as_array()?.iter().find_map(|item| {
        let local = item.get(KIND_FIELD).and_then(Value::as_str) == Some(KIND_LOCAL);
        let path = item.get(PATH_FIELD).and_then(Value::as_str)?;
        (local && normalize(Path::new(path)) == want)
            .then(|| item.get(UUID_FIELD).and_then(Value::as_str))
            .flatten()
            .map(str::to_owned)
    })
}

fn field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

/// 按 [`Place`] 找到或登记项目，新建一条对话。
pub fn create<T: Inbound>(
    conn: &mut Connection<T>,
    place: Place<'_>,
    deadline: Option<Instant>,
) -> Result<NewThread, CallError> {
    let workspace = match place {
        Place::Register(dir) => {
            let path = absolute(dir).to_string_lossy().into_owned();
            let opened = conn.call(
                methods::WORKSPACES_OPEN,
                json!({ PATH_FIELD: path }),
                deadline,
            )?;
            field(&opened, UUID_FIELD)
        }
        Place::IfRegistered(dir) => {
            let list = conn.call(methods::WORKSPACES_LIST, json!({}), deadline)?;
            match_workspace(&list, &absolute(dir))
        }
    };
    let params = match &workspace {
        Some(uuid) => json!({ WORKSPACE_PARAM: uuid }),
        None => json!({}),
    };
    let created = conn.call(methods::THREADS_CREATE, params, deadline)?;
    // 应答里没有 id 是宿主的缺陷；当内部错，不拿空 id 去发消息。
    let thread_id = field(&created, ID_FIELD).ok_or_else(|| {
        CallError::Remote(RemoteError {
            code: BAD_REPLY_CODE.to_owned(),
            ..RemoteError::default()
        })
    })?;
    Ok(NewThread {
        thread_id,
        workspace_uuid: field(&created, WORKSPACE_UUID_FIELD).or(workspace),
    })
}
