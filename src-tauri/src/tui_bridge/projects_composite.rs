//! 联调组（N3）：本地项目转联调组（候选 → 确认）、新建联调组、列出 / 整体替换成员。
//!
//! 主体同图形版 `workspace_core::composite`。转换的选成员照手机随行（`bridgeManage.ts` `convertCoordination`）：
//! 候选 id 是相对项目根的路径（根本身为 `.`），不外发本机绝对路径；不带 `members` 时全选；不认识的 id、个数不在
//! [`COMPOSITE_MIN_MEMBERS`, `COMPOSITE_MAX_MEMBERS`] 回服务层的 `WORKSPACE_COMPOSITE_MEMBER_INVALID`。

use serde_json::{json, Value};

use super::names::kinds;
use super::{changed, confirm_card, confirmed, params, service_error, text_keys};
use crate::commands::error::SerializableError;
use crate::commands::workspace_core::codes::{
    WORKSPACE_COMPOSITE_MEMBER_INVALID, WORKSPACE_CONVERT_NOT_ELIGIBLE,
};
use crate::commands::workspace_core::composite::{
    self, CompositeMemberInput, ConvertMemberInput, NestedGitCandidateInfo, NestedGitDetectionInfo,
};
use crate::storage::db::{COMPOSITE_MAX_MEMBERS, COMPOSITE_MIN_MEMBERS};
use crate::tui_bridge::manage::{bad_param, to_json, write_guard};
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};

/// 项目根本身作为候选时的 id（同手机随行 `candidateId`）。
pub(super) const ROOT_CANDIDATE_ID: &str = ".";
const PATH_SEPARATORS: [char; 2] = ['\\', '/'];
const PARAM_MEMBERS: &str = "members";
const PARAM_NAME: &str = "name";
/// 成员项里的字段。
const MEMBER_ID: &str = "id";
const MEMBER_WORKSPACE_UUID: &str = "workspace_uuid";
const MEMBER_NAME: &str = "name";
const MEMBER_ROLE: &str = "role";
/// 确认卡附带的概要字段名。
const FIELD_CONVERT: &str = "convert";
/// 成员不合法时的原因（同手机随行的英文原文，客户端看 code）。
const MSG_UNKNOWN_MEMBER: &str = "unknown member";
const MSG_CANNOT_CONVERT: &str = "this project cannot be converted";
const OP_CONVERT: &str = "tui_workspace_convert";
const OP_CREATE: &str = "tui_workspace_composite_create";
const OP_SET_MEMBERS: &str = "tui_workspace_composite_set_members";

/// 相对项目根的候选 id（根本身为 `.`）。
pub(super) fn candidate_id(root: &str, candidate: &NestedGitCandidateInfo) -> String {
    if candidate.is_workspace_root || candidate.path == root {
        return ROOT_CANDIDATE_ID.to_owned();
    }
    let relative = candidate.path.strip_prefix(root).unwrap_or(&candidate.path);
    let relative = relative.trim_start_matches(PATH_SEPARATORS);
    if relative.is_empty() {
        ROOT_CANDIDATE_ID.to_owned()
    } else {
        relative.to_owned()
    }
}

/// 候选应答（同手机随行 `convertCandidates`，另带 `already_registered`）。
pub(super) fn candidates_body(detection: &NestedGitDetectionInfo) -> Value {
    let candidates: Vec<Value> = detection
        .candidates
        .iter()
        .map(|candidate| {
            json!({
                "id": candidate_id(&detection.workspace_path, candidate),
                "name": candidate.name,
                "is_root": candidate.is_workspace_root,
                "already_registered": candidate.already_registered,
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

fn member_invalid(message: impl Into<String>) -> BridgeError {
    service_error(SerializableError::new(
        WORKSPACE_COMPOSITE_MEMBER_INVALID,
        message,
    ))
}

fn field<'a>(item: &'a Value, key: &str) -> Option<&'a str> {
    item.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

/// 选成员：不带 `members` 时全部候选都选上；成员项 `{id, name?, role?}`。
pub(super) fn pick_members(
    detection: &NestedGitDetectionInfo,
    members: Option<&Value>,
) -> Result<Vec<ConvertMemberInput>, BridgeError> {
    let root = &detection.workspace_path;
    let by_id: Vec<(String, &NestedGitCandidateInfo)> = detection
        .candidates
        .iter()
        .map(|candidate| (candidate_id(root, candidate), candidate))
        .collect();
    let picked: Vec<(String, Option<String>, String)> = match members {
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let id = field(item, MEMBER_ID).unwrap_or_default().to_owned();
                let name = field(item, MEMBER_NAME).map(str::to_owned);
                (
                    id,
                    name,
                    field(item, MEMBER_ROLE).unwrap_or_default().to_owned(),
                )
            })
            .collect(),
        Some(_) => return Err(bad_param(PARAM_MEMBERS)),
        None => by_id
            .iter()
            .map(|(id, _)| (id.clone(), None, String::new()))
            .collect(),
    };
    let mut specs = Vec::with_capacity(picked.len());
    for (id, name, role) in picked {
        let Some((_, candidate)) = by_id.iter().find(|(known, _)| *known == id) else {
            return Err(member_invalid(format!("{MSG_UNKNOWN_MEMBER}: {id}")));
        };
        specs.push(ConvertMemberInput {
            path: candidate.path.clone(),
            name: Some(name.unwrap_or_else(|| candidate.name.clone())),
            role_description: role,
        });
    }
    if !(COMPOSITE_MIN_MEMBERS..=COMPOSITE_MAX_MEMBERS).contains(&specs.len()) {
        return Err(member_invalid(format!(
            "pick {COMPOSITE_MIN_MEMBERS} to {COMPOSITE_MAX_MEMBERS} repositories"
        )));
    }
    Ok(specs)
}

/// 新建 / 替换成员的成员项 `{workspace_uuid, name?, role?}`。
pub(super) fn composite_members(params: &Value) -> Result<Vec<CompositeMemberInput>, BridgeError> {
    let items = params
        .get(PARAM_MEMBERS)
        .and_then(Value::as_array)
        .ok_or_else(|| bad_param(PARAM_MEMBERS))?;
    items
        .iter()
        .map(|item| {
            let uuid =
                field(item, MEMBER_WORKSPACE_UUID).ok_or_else(|| bad_param(PARAM_MEMBERS))?;
            Ok(CompositeMemberInput {
                workspace_uuid: uuid.to_owned(),
                name: field(item, MEMBER_NAME).map(str::to_owned),
                role_description: field(item, MEMBER_ROLE).unwrap_or_default().to_owned(),
            })
        })
        .collect()
}

fn detect(uuid: &str) -> Result<NestedGitDetectionInfo, BridgeError> {
    composite::detect(crate::host::app_state(), uuid).map_err(service_error)
}

pub(super) async fn candidates(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    Ok(candidates_body(&detect(uuid)?))
}

pub(super) async fn convert(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let detection = detect(uuid)?;
    if !detection.can_convert {
        let reason = detection.reason.clone().filter(|reason| !reason.is_empty());
        return Err(service_error(SerializableError::new(
            WORKSPACE_CONVERT_NOT_ELIGIBLE,
            reason.unwrap_or_else(|| MSG_CANNOT_CONVERT.to_owned()),
        )));
    }
    let members = pick_members(&detection, params.get(PARAM_MEMBERS))?;
    if !confirmed(params) {
        let shown: Vec<Value> = members
            .iter()
            .map(|member| json!({ "name": member.name, "role": member.role_description }))
            .collect();
        let count = members.len().to_string();
        return Err(confirm_card(
            text_keys::CONVERT_CONFIRM,
            &[("name", &detection.workspace_name), ("count", &count)],
            FIELD_CONVERT,
            json!({ "uuid": uuid, "members": shown }),
            None,
        ));
    }
    let state = crate::host::app_state();
    let info = {
        let _guard = write_guard(state, OP_CONVERT).await?;
        composite::convert(state, uuid, members)
            .await
            .map_err(service_error)?
    };
    changed(kinds::WORKSPACES, Some(uuid));
    Ok(to_json(&info))
}

pub(super) async fn create(params: &Value) -> BridgeResult {
    let name = required_str(params, PARAM_NAME)?;
    let members = composite_members(params)?;
    let state = crate::host::app_state();
    let info = {
        let _guard = write_guard(state, OP_CREATE).await?;
        composite::create(state, name, members, |_| {})
            .await
            .map_err(service_error)?
    };
    changed(kinds::WORKSPACES, Some(&info.uuid));
    Ok(to_json(&info))
}

pub(super) async fn members(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let members = composite::list_members(crate::host::app_state(), uuid).map_err(service_error)?;
    Ok(json!({ "members": to_json(&members) }))
}

pub(super) async fn set_members(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let members = composite_members(params)?;
    let state = crate::host::app_state();
    let info = {
        let _guard = write_guard(state, OP_SET_MEMBERS).await?;
        composite::replace_members(state, uuid, members)
            .await
            .map_err(service_error)?
    };
    changed(kinds::WORKSPACES, Some(uuid));
    Ok(to_json(&info))
}
