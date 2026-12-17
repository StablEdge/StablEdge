//! CI/CD 专属对话（方案 §13.1）：对话在创建时绑定一个本地 Git 仓库，之后不可改绑。
//!
//! 记录在 `<user_root>/cicd/conversations.json`（存储域 `user.cicd`），只有非敏感元数据。
//! 对话 / 项目删除时由宿主命令（`thread_delete` / `workspace_delete`）调用 `forget_*` 清理。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::codes;
use super::constants as c;
use super::store::{lock, store_failed, CicdStore};
use crate::forge::types::{ForgeError, ForgeResult};
use crate::git_status::discover::nested_repo_roots;
use crate::git_status::member_scope::resolve_git_dir;
use crate::git_status::security::resolve_allowed_path;
use crate::storage::db::constants::WORKSPACE_KIND_LOCAL;
use crate::storage::db::{open_user_db, thread_workspace_binding, workspace_get, ThreadBinding};

/// 一条 CI/CD 对话与它绑定的仓库。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdConversation {
    pub thread_id: String,
    /// 对话所属的本地项目。
    pub workspace_uuid: String,
    /// 绑定的仓库根（规范化后的绝对路径，不带 Windows `\\?\` 前缀）。
    pub repo_root: String,
    /// 绑定时间（Unix 毫秒）。
    pub created_at: i64,
    /// 是否已授权向本对话的终端注入代码托管令牌（用户首次确认后为 `true`，见 `token_env`）。
    #[serde(default)]
    pub token_grant: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConversationsFile {
    pub(super) version: u32,
    #[serde(default)]
    pub(super) conversations: Vec<CicdConversation>,
}

fn reject(code: &'static str, message: &str) -> ForgeError {
    ForgeError::new(code, message.to_string())
}

/// 规范化路径去掉 Windows 扩展前缀，前端与 Git 状态栏用的是普通绝对路径。
fn plain_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))
        .unwrap_or(&raw)
        .to_string()
}

impl CicdStore {
    pub fn conversations(&self) -> ForgeResult<Vec<CicdConversation>> {
        let _guard = lock("读取 CI/CD 对话")?;
        Ok(self
            .read::<ConversationsFile>(c::CONVERSATIONS_FILE)?
            .conversations)
    }

    /// 某条对话的绑定；不是 CI/CD 对话时返回 `None`。
    pub fn conversation(&self, thread_id: &str) -> ForgeResult<Option<CicdConversation>> {
        Ok(self
            .conversations()?
            .into_iter()
            .find(|item| item.thread_id == thread_id))
    }

    /// 读改写对话列表；`change` 返回 `false` 表示没有改动，不落盘。
    fn update_conversations<R>(
        &self,
        change: impl FnOnce(&mut Vec<CicdConversation>) -> ForgeResult<(bool, R)>,
    ) -> ForgeResult<R> {
        let _guard = lock("写入 CI/CD 对话")?;
        let mut list = self
            .read::<ConversationsFile>(c::CONVERSATIONS_FILE)?
            .conversations;
        let (changed, result) = change(&mut list)?;
        if changed {
            self.write(
                c::CONVERSATIONS_FILE,
                &ConversationsFile {
                    version: c::STORE_VERSION,
                    conversations: list,
                },
            )?;
        }
        Ok(result)
    }

    /// 对话被删除：去掉它的绑定（没有绑定时不写文件）。
    pub fn forget_conversations(&self, thread_ids: &[String]) -> ForgeResult<()> {
        self.update_conversations(|list| {
            let before = list.len();
            list.retain(|item| !thread_ids.contains(&item.thread_id));
            Ok((list.len() != before, ()))
        })
    }

    /// 项目被删除：去掉该项目下所有 CI/CD 对话的绑定。
    pub fn forget_workspace_conversations(&self, workspace_uuid: &str) -> ForgeResult<()> {
        self.update_conversations(|list| {
            let before = list.len();
            list.retain(|item| item.workspace_uuid != workspace_uuid);
            Ok((list.len() != before, ()))
        })
    }

    /// 记录本对话已授权注入代码托管令牌；不是 CI/CD 对话时返回 `false`（由调用方记在内存）。
    pub fn grant_token(&self, thread_id: &str) -> ForgeResult<bool> {
        self.update_conversations(|list| {
            let Some(item) = list.iter_mut().find(|item| item.thread_id == thread_id) else {
                return Ok((false, false));
            };
            let changed = !item.token_grant;
            item.token_grant = true;
            Ok((changed, true))
        })
    }
}

/// 校验对话所属项目，返回 `(workspace_uuid, 项目根)`。
fn local_project_of(user_root: &Path, thread_id: &str) -> ForgeResult<(String, PathBuf)> {
    let conn = open_user_db(user_root).map_err(|_| store_failed("读取对话"))?;
    let binding =
        thread_workspace_binding(&conn, thread_id).map_err(|_| store_failed("读取对话"))?;
    let uuid = match binding {
        ThreadBinding::Missing => return Err(reject(codes::THREAD_NOT_FOUND, "对话不存在")),
        ThreadBinding::Global => {
            return Err(reject(codes::THREAD_NOT_LOCAL, "全局对话不能绑定仓库"))
        }
        ThreadBinding::Workspace(uuid) => uuid,
    };
    let row = workspace_get(&conn, &uuid)
        .map_err(|_| store_failed("读取项目"))?
        .ok_or_else(|| reject(codes::THREAD_NOT_LOCAL, "对话所属项目已不存在"))?;
    if row.kind != WORKSPACE_KIND_LOCAL {
        return Err(reject(
            codes::THREAD_NOT_LOCAL,
            "只有本地项目的对话能绑定仓库（不支持 SSH / 联调组）",
        ));
    }
    Ok((uuid, row.path))
}

/// 绑定前的全部校验：对话属于本地项目、仓库在项目根之内且是 Git 仓库根。
fn check_bind(
    user_root: &Path,
    thread_id: &str,
    repo_root: &Path,
) -> ForgeResult<(String, PathBuf)> {
    let (workspace_uuid, project_root) = local_project_of(user_root, thread_id)?;
    let repo = resolve_allowed_path(repo_root, std::slice::from_ref(&project_root))
        .map_err(|_| reject(codes::REPO_OUTSIDE_PROJECT, "仓库不在对话所属项目之内"))?;
    match resolve_git_dir(&repo) {
        Ok(Some(_)) => Ok((workspace_uuid, repo)),
        _ => Err(reject(codes::NOT_A_REPO, "目录不是 Git 仓库根")),
    }
}

/// 本地项目里可绑定的仓库根：项目根本身是仓库时排第一，再列项目内的独立子仓库（浅层在前）。
///
/// 项目文件夹本身不是仓库、只装着一批独立仓库时，「+」靠它让用户选仓库。
/// 扫描复用 Git 状态栏的子仓库发现（有限深度、跳过依赖 / 隐藏目录、上限见 `git_status::constants`）。
pub fn repo_candidates(user_root: &Path, workspace_uuid: &str) -> ForgeResult<Vec<String>> {
    let conn = open_user_db(user_root).map_err(|_| store_failed("读取项目"))?;
    let row = workspace_get(&conn, workspace_uuid)
        .map_err(|_| store_failed("读取项目"))?
        .ok_or_else(|| reject(codes::THREAD_NOT_LOCAL, "项目不存在"))?;
    if row.kind != WORKSPACE_KIND_LOCAL {
        return Err(reject(
            codes::THREAD_NOT_LOCAL,
            "只有本地项目能绑定仓库（不支持 SSH / 联调组）",
        ));
    }
    Ok(candidates_under(&row.path))
}

fn candidates_under(project_root: &Path) -> Vec<String> {
    let own = matches!(resolve_git_dir(project_root), Ok(Some(_)));
    own.then(|| project_root.to_path_buf())
        .into_iter()
        .chain(nested_repo_roots(project_root))
        .map(|path| plain_path(&path))
        .collect()
}

/// 把对话绑定到仓库（一次性，不可改绑）。
pub fn bind(
    store: &CicdStore,
    user_root: &Path,
    thread_id: &str,
    repo_root: &Path,
    now_ms: i64,
) -> ForgeResult<CicdConversation> {
    let thread_id = thread_id.trim();
    if thread_id.is_empty() {
        return Err(reject(codes::THREAD_NOT_FOUND, "对话不存在"));
    }
    let (workspace_uuid, repo) = check_bind(user_root, thread_id, repo_root)?;
    let record = CicdConversation {
        thread_id: thread_id.to_string(),
        workspace_uuid,
        repo_root: plain_path(&repo),
        created_at: now_ms,
        token_grant: false,
    };
    store.update_conversations(|list| {
        if list.iter().any(|item| item.thread_id == record.thread_id) {
            return Err(reject(codes::ALREADY_BOUND, "对话已绑定仓库，不能改绑"));
        }
        list.push(record.clone());
        Ok((true, record.clone()))
    })
}

#[cfg(test)]
#[path = "conversations_tests.rs"]
mod tests;
