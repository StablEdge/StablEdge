//! 项目规则的共用主体（支8b）：列出、查看、直接编辑项目的 `AGENTS.md` / `AGENTS.override.md`
//! （本地与 SSH 项目）。图形版命令（`commands::project_rules`）与终端桥（`tui_bridge::memory_admin`）都调这里。
//!
//! 只给用户直接编辑；agent 仍须走规则提案。写入带读取时的内容哈希（`sha256:` + 十六进制），文件在打开后
//! 被改动过则返回 `PROJECT_RULES_CONFLICT`。写成后发 `settings_changed{section: "project_rules"}`。
//! 作用域令牌与写锁由入口自己拿。日志不记规则正文。

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::memory_core::{
    fields, notify_settings_changed, ready_state, sections, SettingsInitiator,
};
use crate::security::rule_admin::{
    self, RuleFileContent, RuleFileList, RuleMemberRoot, ERROR_CONFLICT, ERROR_READONLY,
    ERROR_UNAVAILABLE,
};

/// 规则层的错误形如 `PROJECT_RULES_CONFLICT: ...`，认得的代码原样提出来，其余算校验错误。
pub(crate) fn map_error(message: String) -> SerializableError {
    let code = [ERROR_CONFLICT, ERROR_READONLY, ERROR_UNAVAILABLE]
        .into_iter()
        .find(|code| message.starts_with(code));
    match code {
        Some(code) => SerializableError::new(code, message),
        None => SerializableError::validation(message),
    }
}

/// 工作区 → 规则根（单项目一个，联调组每个成员一个）。
async fn members(ctx: &HostContext, workspace_uuid: String) -> CommandResult<Vec<RuleMemberRoot>> {
    let user_root = ready_state(ctx, ERROR_UNAVAILABLE)?
        .account_scope_snapshot()
        .user_root;
    crate::runtime::spawn_blocking(move || {
        rule_admin::members_for_workspace(&user_root, &workspace_uuid)
    })
    .await
    .map_err(|error| SerializableError::internal(ERROR_UNAVAILABLE, error))?
    .map_err(map_error)
}

/// 项目内全部规则文件（每层目录的 override / AGENTS.md / 旧名），附生效标记与内容哈希。
pub(crate) async fn list(ctx: &HostContext, workspace_uuid: String) -> CommandResult<RuleFileList> {
    let members = members(ctx, workspace_uuid).await?;
    let state = ready_state(ctx, ERROR_UNAVAILABLE)?;
    Ok(rule_admin::list(&state.remote, &members).await)
}

/// 读取一个规则文件；不存在时 `exists = false`（用于新建）。
pub(crate) async fn read(
    ctx: &HostContext,
    workspace_uuid: String,
    member_id: &str,
    relative_path: &str,
) -> CommandResult<RuleFileContent> {
    let members = members(ctx, workspace_uuid).await?;
    let state = ready_state(ctx, ERROR_UNAVAILABLE)?;
    rule_admin::read(&state.remote, &members, member_id, relative_path)
        .await
        .map_err(map_error)
}

/// 一次写入要的参数（`expected_hash` 为读取时的内容哈希；新建传 `None`）。
pub(crate) struct RuleWrite<'a> {
    pub workspace_uuid: String,
    pub member_id: &'a str,
    pub relative_path: &'a str,
    pub content: &'a str,
    pub expected_hash: Option<&'a str>,
}

/// 保存规则文件。
pub(crate) async fn write(
    ctx: &HostContext,
    input: RuleWrite<'_>,
    initiator: SettingsInitiator,
) -> CommandResult<RuleFileContent> {
    let members = members(ctx, input.workspace_uuid).await?;
    let state = ready_state(ctx, ERROR_UNAVAILABLE)?;
    let saved = rule_admin::write(
        &state.remote,
        &members,
        input.member_id,
        input.relative_path,
        input.content,
        input.expected_hash,
    )
    .await
    .map_err(map_error)?;
    notify_settings_changed(
        ctx,
        sections::PROJECT_RULES,
        fields::PROJECT_RULES,
        initiator,
    );
    Ok(saved)
}
