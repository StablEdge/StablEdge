//! 沙箱落在哪个仓库：执行根目录本身不是 git 仓库、而是多个仓库的父目录时，按 `repo` 参数或
//! 扫描结果定位到具体仓库（0.4.4「子代理沙箱按仓库定位」）。
//!
//! - 传了 `repo`（相对执行根目录）：必须在执行根目录里、且是 git 顶层目录（工作树也行，池的键按主仓库算）。
//! - 没传、执行根目录本身在仓库里：行为不变。
//! - 没传、派到已有分支：任务分支用建分支时的目录；集成分支只有一条时用它，多条要求 `repo`。
//! - 没传、新建分支：向下扫 [`SCAN_DEPTH`] 层，只有一个仓库就用它，多个返回 [`ERROR_REPO_REQUIRED`]
//!   并列出候选（不猜），一个都没有才走影子仓库。

use std::path::{Component, Path, PathBuf};

use crate::security::path_norm::norm;
use crate::storage::db::subagent_branch::{self as branches, INTEGRATION_NAME};

use super::super::{ops, WorktreeError};
use super::{with_db, ERROR_UNKNOWN_BRANCH};

/// 执行根目录下有多个仓库、需要主 Agent 用 `repo` 指定。
pub const ERROR_REPO_REQUIRED: &str = "repo_required";
/// `repo` 越出执行根目录、目录不存在或不是 git 顶层目录。
pub const ERROR_REPO_INVALID: &str = "repo_invalid";
/// 错误消息末尾附候选（JSON 字符串数组），sidecar 按它拆成结构化字段。
pub const CANDIDATES_MARKER: &str = " candidates=";
/// 向下扫几层找仓库（1 = 直接子目录）。
const SCAN_DEPTH: usize = 2;
/// 扫描最多看这么多个目录，防止父目录很大时卡住。
const SCAN_MAX_DIRS: usize = 4_000;
const GIT_ENTRY: &str = ".git";
/// 扫描时不进入的目录（依赖、编译产物）；以 `.` 开头的隐藏目录也跳过。
const SCAN_SKIP: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "venv",
    "__pycache__",
];
const CURRENT_DIR: &str = ".";

/// 这次要做什么：决定没传 `repo` 时怎么推断。
#[derive(Debug, Clone, Copy)]
pub enum Intent<'a> {
    /// 建新分支（`branch_create`、沙箱 run 自动建分支）。
    Create,
    /// 派到本对话已有的分支（`integration` = 集成分支）。
    Branch(&'a str),
}

/// 解析结果：沙箱的起点目录，以及比它大的对话执行根目录（子代理在执行根里、这个仓库之外只读）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    pub origin_root: PathBuf,
    pub scope_root: Option<PathBuf>,
}

fn invalid(message: impl Into<String>) -> WorktreeError {
    WorktreeError::new(ERROR_REPO_INVALID, message)
}

fn comparable(path: &Path) -> String {
    let text = norm(path).to_string_lossy().replace('\\', "/");
    let text = text.trim_end_matches('/').to_string();
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    }
}

pub(super) fn same_dir(a: &Path, b: &Path) -> bool {
    comparable(a) == comparable(b)
}

/// 给主 Agent 看的写法：在执行根目录下时写相对路径，否则原样。
fn display(path: &Path, exec_root: Option<&Path>) -> String {
    let relative = exec_root.and_then(|root| super::super::strip_root(path, root));
    match relative {
        Some(rest) if rest.as_os_str().is_empty() => CURRENT_DIR.to_string(),
        Some(rest) => rest.to_string_lossy().replace('\\', "/"),
        None => path.to_string_lossy().into_owned(),
    }
}

/// 候选不止一个：返回 `repo_required`，消息末尾带候选。
pub(super) fn repo_required(
    what: &str,
    candidates: &[PathBuf],
    exec_root: Option<&Path>,
) -> WorktreeError {
    let shown: Vec<String> = candidates.iter().map(|p| display(p, exec_root)).collect();
    let json = serde_json::to_string(&shown).unwrap_or_default();
    WorktreeError::new(
        ERROR_REPO_REQUIRED,
        format!(
            "{what}涉及 {} 个仓库，用 repo 指定其一（路径相对执行根目录）：{}{CANDIDATES_MARKER}{json}",
            shown.len(),
            shown.join("、")
        ),
    )
}

/// `repo` 换成执行根目录里的绝对路径并校验是 git 顶层目录；`.` 表示执行根目录本身。
pub async fn validate(exec_root: &Path, repo: &str) -> Result<PathBuf, WorktreeError> {
    let repo = repo.trim();
    let relative = Path::new(repo);
    if repo.is_empty() || repo == CURRENT_DIR {
        return Ok(exec_root.to_path_buf());
    }
    let escapes = relative
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir));
    if relative.is_absolute() || escapes {
        return Err(invalid(format!(
            "repo `{repo}` 必须是执行根目录下的相对路径，不能是绝对路径或含 `..`"
        )));
    }
    let dir = exec_root.join(relative);
    if !dir.is_dir() {
        return Err(invalid(format!("repo `{repo}` 在执行根目录下不存在")));
    }
    match ops::toplevel(&dir).await? {
        Some(top) if same_dir(&top, &dir) => Ok(dir),
        Some(top) => Err(invalid(format!(
            "repo `{repo}` 不是仓库的顶层目录，它在仓库 {} 里",
            display(&top, Some(exec_root))
        ))),
        None => Err(invalid(format!("repo `{repo}` 不是 git 仓库"))),
    }
}

fn is_repo_dir(dir: &Path) -> bool {
    dir.join(GIT_ENTRY).exists()
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SCAN_SKIP.contains(&name)
}

/// 执行根目录下 [`SCAN_DEPTH`] 层以内的 git 仓库（找到仓库就不再往里找），按路径排序。
pub fn scan(exec_root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut level = vec![exec_root.to_path_buf()];
    let mut visited = 0usize;
    for _ in 0..SCAN_DEPTH {
        let mut next = Vec::new();
        for dir in &level {
            let Ok(entries) = std::fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.flatten() {
                visited += 1;
                if visited > SCAN_MAX_DIRS {
                    break;
                }
                let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
                let name = entry.file_name().to_string_lossy().into_owned();
                if !is_dir || skipped(&name) {
                    continue;
                }
                let path = entry.path();
                if is_repo_dir(&path) {
                    found.push(path);
                } else {
                    next.push(path);
                }
            }
        }
        level = next;
    }
    found.sort();
    found
}

fn scoped(origin_root: PathBuf, exec_root: &Path) -> Resolved {
    let scope_root = (!same_dir(&origin_root, exec_root)).then(|| exec_root.to_path_buf());
    Resolved {
        origin_root,
        scope_root,
    }
}

/// 派到已有分支、没传 `repo`：从分支记录里找目录。
fn from_branch(
    user_root: &Path,
    thread_id: &str,
    exec_root: &Path,
    name: &str,
) -> Result<PathBuf, WorktreeError> {
    if name != INTEGRATION_NAME {
        let row = with_db(user_root, |conn| branches::get_task(conn, thread_id, name))?
            .ok_or_else(|| super::branches::unknown(name))?;
        return Ok(PathBuf::from(row.base_root));
    }
    let rows = with_db(user_root, |conn| branches::integrations(conn, thread_id))?;
    match rows.as_slice() {
        [] => Err(WorktreeError::new(
            ERROR_UNKNOWN_BRANCH,
            "本对话还没有集成分支：先 branch_merge 一个任务分支",
        )),
        [only] => Ok(PathBuf::from(&only.base_root)),
        many => {
            let roots: Vec<PathBuf> = many.iter().map(|r| PathBuf::from(&r.base_root)).collect();
            Err(repo_required("集成分支", &roots, Some(exec_root)))
        }
    }
}

/// 沙箱的起点目录：见模块说明。
pub async fn resolve(
    user_root: &Path,
    thread_id: &str,
    exec_root: &Path,
    repo: Option<&str>,
    intent: Intent<'_>,
) -> Result<Resolved, WorktreeError> {
    if let Some(repo) = repo.map(str::trim).filter(|r| !r.is_empty()) {
        return Ok(scoped(validate(exec_root, repo).await?, exec_root));
    }
    if ops::toplevel(exec_root).await?.is_some() {
        return Ok(scoped(exec_root.to_path_buf(), exec_root));
    }
    if let Intent::Branch(name) = intent {
        let origin = from_branch(user_root, thread_id, exec_root, name.trim())?;
        return Ok(scoped(origin, exec_root));
    }
    let root = exec_root.to_path_buf();
    let found = tokio::task::spawn_blocking(move || scan(&root))
        .await
        .unwrap_or_default();
    match found.as_slice() {
        [] => Ok(scoped(exec_root.to_path_buf(), exec_root)),
        [only] => Ok(scoped(only.clone(), exec_root)),
        many => Err(repo_required("执行根目录下", many, Some(exec_root))),
    }
}

/// `repo` 对应的池键（`integration_apply` / 删除集成分支按它挑仓库）；没传时为 `None`。
pub async fn key_of(exec_root: &Path, repo: Option<&str>) -> Result<Option<String>, WorktreeError> {
    let Some(repo) = repo.map(str::trim).filter(|r| !r.is_empty()) else {
        return Ok(None);
    };
    let dir = validate(exec_root, repo).await?;
    // `.` 且执行根目录不是仓库：影子仓库的键（与 `shadow::locate` 同一算法）。
    let key = match ops::main_root(&dir).await? {
        Some(main) => super::repo_key(&main),
        None => super::repo_key(&norm(&dir)),
    };
    Ok(Some(key))
}
