//! `project_rules.list / read / write`：项目的 `AGENTS.md` / `AGENTS.override.md`，本体 `rules_core`（同图形版设置页）。
//!
//! 写入带读取时的 `contentHash`；文件在读取后被改过回 `PROJECT_RULES_CONFLICT`，终端提示重新打开。日志不记规则全文。

use serde_json::Value;

use super::{host, raw_str, ready};
use crate::memory_core::SettingsInitiator;
use crate::rules_core::{self, RuleWrite};
use crate::tui_bridge::manage::{bad_param, to_json, write_guard};
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};

const OP_WRITE: &str = "tui_project_rules_write";
const PARAM_WORKSPACE: &str = "workspace_uuid";
const PARAM_MEMBER: &str = "member_id";
const PARAM_PATH: &str = "relative_path";
const PARAM_CONTENT: &str = "content";
const PARAM_EXPECTED_HASH: &str = "expected_hash";

/// `expected_hash`：字符串是读取时的哈希；`null` 或不给表示新建；别的类型算参数错。
pub(super) fn expected_hash(params: &Value) -> Result<Option<&str>, BridgeError> {
    match params.get(PARAM_EXPECTED_HASH) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(hash)) => Ok(Some(hash.as_str())),
        Some(_) => Err(bad_param(PARAM_EXPECTED_HASH)),
    }
}

fn workspace(params: &Value) -> Result<String, BridgeError> {
    Ok(required_str(params, PARAM_WORKSPACE)?.to_owned())
}

pub(super) async fn list(params: &Value) -> BridgeResult {
    let workspace_uuid = workspace(params)?;
    Ok(to_json(&rules_core::list(host()?, workspace_uuid).await?))
}

pub(super) async fn read(params: &Value) -> BridgeResult {
    let workspace_uuid = workspace(params)?;
    let member_id = required_str(params, PARAM_MEMBER)?;
    let relative_path = required_str(params, PARAM_PATH)?;
    let content = rules_core::read(host()?, workspace_uuid, member_id, relative_path).await?;
    Ok(to_json(&content))
}

pub(super) async fn write(params: &Value) -> BridgeResult {
    let input = RuleWrite {
        workspace_uuid: workspace(params)?,
        member_id: required_str(params, PARAM_MEMBER)?,
        relative_path: required_str(params, PARAM_PATH)?,
        content: raw_str(params, PARAM_CONTENT)?,
        expected_hash: expected_hash(params)?,
    };
    let ctx = host()?;
    let _guard = write_guard(ready(ctx)?, OP_WRITE).await?;
    let saved = rules_core::write(ctx, input, SettingsInitiator::Terminal).await?;
    Ok(to_json(&saved))
}
