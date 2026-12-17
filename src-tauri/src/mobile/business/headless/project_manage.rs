//! 删项目、转联调组（bridgeManage.ts `deleteProject` / `convertCandidates` / `convertCoordination`，
//! docs/手机随行配对方案.md §6.12）。
//!
//! 二次确认在手机上：协议里没有确认码或 `confirm` 字段，手机先弹确认，桌面不再确认（§6.12「危险操作由
//! 手机先确认，桌面不再弹窗」，图形版同样收到就执行）。宿主执行前照图形版命令再核一次：
//! - 项目在不在、是不是当前账号的：当前用户库里的项目表（[`find_project`]，同 `manage::project`）；
//! - 账号作用域：宿主签发当前作用域令牌，经 `scope_guard::require_current_scope` 核维护期 / 切换期 /
//!   令牌，并在整个写入期间持作用域读锁（[`write_guard`]，同图形版 `workspace_write_guard`）；
//! - 项目里有对话在跑：同图形版不拒绝，删项目时先停掉其下的终端 Agent，再逐条按侧栏删除（停流、清理）。
//!
//! 主体与图形版命令共用 `commands::workspace_host`。侧栏分组（`forgetWorkspace`）宿主没有，不清。
use serde_json::{json, Value};

use super::super::view::ProjectInput;
use super::ack::{self, code, fail, ok, write_guard, Ack, Fail};
use super::{inputs, Core};
use crate::commands::workspace_host;
use crate::state::AppState;
use crate::storage::db::{COMPOSITE_MAX_MEMBERS, COMPOSITE_MIN_MEMBERS, WORKSPACE_KIND_LOCAL};
use crate::storage::workspace_convert::{
    detect_nested_git, ConvertMemberSpec, NestedGitCandidate, NestedGitDetection,
};
use crate::tui_bridge::host_api;

/// 项目根本身作为候选时给手机的 id（同 bridgeManage.ts `candidateId`）。
const ROOT_CANDIDATE_ID: &str = ".";
const PATH_SEPARATORS: [char; 2] = ['\\', '/'];
const OP_DELETE: &str = "mobile_project_delete";
const OP_CONVERT: &str = "mobile_project_convert";
const MSG_ONLY_LOCAL: &str = "only local projects can become a coordination group";
const MSG_CANNOT_CONVERT: &str = "this project cannot be converted";

/// 当前用户的这个项目（每次重读，同 `manage::project`）。
async fn find_project(core: &mut Core, project_id: &str) -> Option<ProjectInput> {
    core.caches.invalidate_projects();
    core.caches
        .projects()
        .await
        .into_iter()
        .find(|project| project.id == project_id)
}

/// 改完项目：项目与对话列表下一拍重读并推。
fn refresh(core: &mut Core) {
    core.caches.invalidate_projects();
    core.caches.invalidate(None);
    core.dirty = true;
    super::kick();
}

/// bridgeManage.ts `candidateId`：相对项目根的路径（根本身为 `.`），不外发本机绝对路径。
pub(super) fn candidate_id(root: &str, candidate: &NestedGitCandidate) -> String {
    let path = candidate.path.to_string_lossy();
    if candidate.is_workspace_root || path == root {
        return ROOT_CANDIDATE_ID.to_owned();
    }
    let relative = path.strip_prefix(root).unwrap_or(&path);
    let relative = relative.trim_start_matches(PATH_SEPARATORS);
    if relative.is_empty() {
        ROOT_CANDIDATE_ID.to_owned()
    } else {
        relative.to_owned()
    }
}

/// bridgeManage.ts `detect`：项目在、是本地项目，再检测嵌套仓库。
async fn detect(project_id: &str) -> Result<NestedGitDetection, Fail> {
    let project = find_project(&mut *super::core().await, project_id).await;
    let Some(project) = project else {
        return Err(Fail::new(code::NOT_FOUND, ""));
    };
    if project.kind.as_deref() != Some(WORKSPACE_KIND_LOCAL) {
        return Err(Fail::new(code::BAD_REQUEST, MSG_ONLY_LOCAL));
    }
    let root = crate::host::app_state().user_root();
    let uuid = project_id.to_owned();
    crate::runtime::spawn_blocking(move || detect_nested_git(&root, &uuid))
        .await
        .map_err(|error| error.to_string())
        .and_then(|detected| detected)
        .map_err(|error| Fail::new(code::REJECTED, error))
}

/// 候选回执（bridgeManage.ts `convertCandidates`）。
pub(super) fn candidates_body(detection: &NestedGitDetection) -> Value {
    let root = detection.workspace_path.to_string_lossy();
    let candidates: Vec<Value> = detection
        .candidates
        .iter()
        .map(|candidate| {
            json!({
                "id": candidate_id(&root, candidate),
                "name": candidate.name,
                "is_root": candidate.is_workspace_root,
            })
        })
        .collect();
    json!({
        "can_convert": detection.can_convert,
        "reason": detection.reason,
        "min": COMPOSITE_MIN_MEMBERS,
        "max": COMPOSITE_MAX_MEMBERS,
        "candidates": candidates,
    })
}

/// `project.convert_candidates {project_id}`。
pub(super) async fn candidates(body: &Value) -> Ack {
    let detection = detect(ack::str_of(body, "project_id")).await?;
    Ok(candidates_body(&detection))
}

/// bridgeManage.ts `convertCoordination` 的选成员：不带 `members` 时全部候选都选上（同桌面弹窗默认）；
/// 不认识的 id、个数不在 [min, max] 都是 `bad_request`。
pub(super) fn pick_members(
    detection: &NestedGitDetection,
    members: Option<&Value>,
) -> Result<Vec<ConvertMemberSpec>, Fail> {
    let root = detection.workspace_path.to_string_lossy();
    let by_id: Vec<(String, &NestedGitCandidate)> = detection
        .candidates
        .iter()
        .map(|candidate| (candidate_id(&root, candidate), candidate))
        .collect();
    let picked: Vec<(String, String)> = match members.and_then(Value::as_array) {
        Some(items) => items
            .iter()
            .map(|item| {
                let field = |key: &str| item.get(key).and_then(Value::as_str).unwrap_or_default();
                (field("id").to_owned(), field("role").trim().to_owned())
            })
            .collect(),
        None => by_id
            .iter()
            .map(|(id, _)| (id.clone(), String::new()))
            .collect(),
    };
    let mut specs = Vec::with_capacity(picked.len());
    for (id, role) in picked {
        let Some((_, candidate)) = by_id.iter().find(|(known, _)| *known == id) else {
            return Err(Fail::new(
                code::BAD_REQUEST,
                format!("unknown member: {id}"),
            ));
        };
        specs.push(ConvertMemberSpec {
            path: candidate.path.clone(),
            name: Some(candidate.name.clone()),
            role_description: role,
        });
    }
    if !(COMPOSITE_MIN_MEMBERS..=COMPOSITE_MAX_MEMBERS).contains(&specs.len()) {
        let message =
            format!("pick {COMPOSITE_MIN_MEMBERS} to {COMPOSITE_MAX_MEMBERS} repositories");
        return Err(Fail::new(code::BAD_REQUEST, message));
    }
    Ok(specs)
}

/// `project.convert_coordination {project_id, members?: [{id, role?}]}`。
pub(super) async fn convert(body: &Value) -> Ack {
    let project_id = ack::str_of(body, "project_id");
    let detection = detect(project_id).await?;
    if !detection.can_convert {
        let reason = detection.reason.filter(|reason| !reason.is_empty());
        return fail(
            code::BAD_REQUEST,
            reason.unwrap_or_else(|| MSG_CANNOT_CONVERT.into()),
        );
    }
    let specs = pick_members(&detection, body.get("members"))?;
    let state = crate::host::app_state();
    let converted = {
        let _guard = write_guard(state, OP_CONVERT).await?;
        workspace_host::convert_in_scope(state, project_id, specs).await
    };
    refresh(&mut *super::core().await);
    match converted {
        Ok(_) => ok(),
        Err(error) => fail(code::REJECTED, error.message()),
    }
}

/// `project.delete {project_id}`：与侧栏确认删除项目一样，删项目，再删项目里的所有对话。
pub(super) async fn delete(body: &Value) -> Ack {
    let project_id = ack::str_of(body, "project_id");
    if find_project(&mut *super::core().await, project_id)
        .await
        .is_none()
    {
        return fail(code::NOT_FOUND, "");
    }
    let state = crate::host::app_state();
    let removed = {
        let _guard = write_guard(state, OP_DELETE).await?;
        workspace_host::delete_in_scope(state, project_id).await
    };
    let outcome = match removed {
        Ok(thread_ids) => delete_threads(state, &thread_ids).await,
        Err(error) => Err(error.message()),
    };
    refresh(&mut *super::core().await);
    match outcome {
        Ok(()) => ok(),
        Err(message) => fail(code::REJECTED, message),
    }
}

/// 图形版前端随后对项目里的每条对话 `deleteThread`：停流、删除（共用 `workspace_host`，终端桥同款），
/// 再逐条通知侧栏与终端。
async fn delete_threads(state: &AppState, thread_ids: &[String]) -> Result<(), String> {
    let outcome = workspace_host::delete_project_threads(state, thread_ids).await;
    for thread_id in thread_ids {
        super::core().await.plugins.remove(thread_id);
        host_api::notify_thread(thread_id, inputs::busy(thread_id).await);
    }
    outcome
}

#[cfg(test)]
#[path = "project_manage_tests.rs"]
mod tests;
