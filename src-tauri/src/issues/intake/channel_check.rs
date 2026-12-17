//! 飞书派任务走远端控制渠道时的连接校验（`issue_intake_check` 的飞书分支）。
//!
//! 不拿应用凭据去调飞书接口，而是看渠道这一侧：有没有选飞书账号、选定的账号在不在、启没启用，连接器连没连上，
//! 勾选的任务群是否仍在放行名单里，以及补拉调度报上来的状态（缺 `group_msg`、单个群补拉失败）。
//! 每个问题都给具名码（`ISSUE_INTAKE_*`）和涉及的对象，前端按码给处理指引。
//!
//! 连通按账号看（与补拉同口径）：进程活着、但选定的账号在降级账本里时，报这个账号的问题；
//! 只是别的账号掉线把整进程标成 degraded 时不报，免得一个账号掉线被说成整条链路不可用。
//!
//! 纯函数：渠道配置、连接器状态、账号账本、补拉状态都由调用方取好传进来，便于测试锁住问题码。

use super::channel_backfill::BackfillStatus;
use super::channel_constants::{BACKFILL_BOT_NOT_IN_CHAT, SCOPE_GROUP_MSG};
use super::credentials::{IntakeCheckProblem, IntakeConnectionCheck};
use super::settings::FeishuIntakeSettings;
use crate::channel::account_inbound::{self, AccountInboundStatus};
use crate::channel::backfill::CHANNEL_INBOUND_DENIED;
use crate::channel::config::{ChannelConfig, ConnectorAccountConfig, ConnectorProvider};
use crate::channel::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use crate::issues::codes::{
    ISSUE_INTAKE_BACKFILL_FAILED, ISSUE_INTAKE_BACKFILL_SCOPE_MISSING,
    ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE, ISSUE_INTAKE_CHANNEL_DEGRADED,
    ISSUE_INTAKE_CHANNEL_NOT_CONNECTED, ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED,
    ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT, ISSUE_INTAKE_FEISHU_NOT_MIGRATED,
};

fn problem(code: &str, target: Option<&str>, detail: Option<&str>) -> IntakeCheckProblem {
    IntakeCheckProblem {
        code: code.to_owned(),
        target: target.map(str::to_owned),
        detail: detail.map(str::to_owned),
    }
}

/// 设置里选定的飞书账号（远端控制整体开着、账号存在且启用）。
pub fn selected_account<'a>(
    feishu: &FeishuIntakeSettings,
    config: &'a ChannelConfig,
) -> Option<&'a ConnectorAccountConfig> {
    let account_id = feishu.account_id.trim();
    config
        .accounts
        .iter()
        .filter(|_| config.enabled)
        .find(|item| item.provider == ConnectorProvider::Lark && item.account_id == account_id)
        .filter(|item| item.enabled)
}

fn connection_problems(
    health: &ConnectorStatus,
    account_id: &str,
    accounts_down: &[AccountInboundStatus],
) -> Vec<IntakeCheckProblem> {
    let detail = health.error_code.as_deref();
    if !account_inbound::alive(health) {
        return vec![problem(ISSUE_INTAKE_CHANNEL_NOT_CONNECTED, None, detail)];
    }
    // 选定的这个账号没有收消息连接：报它自己（target 是账号 id、detail 是它的错误码）。
    let lark = ConnectorProvider::Lark.slug();
    let mut problems: Vec<IntakeCheckProblem> = accounts_down
        .iter()
        .filter(|item| item.provider == lark && item.account_id == account_id)
        .map(|item| {
            problem(
                ISSUE_INTAKE_CHANNEL_DEGRADED,
                Some(account_id),
                Some(&item.error_code),
            )
        })
        .collect();
    // 整进程的降级码就是某个掉线账号的码：降级只来自按账号的帧，别的账号掉线不算这条链路的
    // 问题。码对不上的（不带账号的降级，如取不到机器人身份 BOT_INFO_FAILED，@ 识别不可靠）照旧报。
    // 按账号的降级帧没带码时整进程的码为空、账本里记的是兜底码，也算来自账号。
    let from_accounts = !accounts_down.is_empty()
        && (detail.is_none()
            || accounts_down
                .iter()
                .any(|item| Some(item.error_code.as_str()) == detail));
    if health.state == ConnectorLifecycleState::Degraded && !from_accounts {
        problems.push(problem(ISSUE_INTAKE_CHANNEL_DEGRADED, None, detail));
    }
    problems
}

/// 补拉报上来的单群错误 → 具名问题；放行问题已经单独报过的不重复。
fn backfill_problem(chat: &str, code: &str) -> Option<IntakeCheckProblem> {
    if code == CHANNEL_INBOUND_DENIED {
        return None;
    }
    let named = if code == BACKFILL_BOT_NOT_IN_CHAT {
        ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT
    } else {
        ISSUE_INTAKE_BACKFILL_FAILED
    };
    Some(problem(named, Some(chat), Some(code)))
}

/// 校验飞书派任务的渠道链路（不看按账号账本）。见 [`check_accounts`]。
///
/// 仅测试用：命令侧直接调 [`check_accounts`]。
#[cfg(test)]
pub fn check(
    feishu: &FeishuIntakeSettings,
    config: &ChannelConfig,
    health: &ConnectorStatus,
    backfill: &BackfillStatus,
) -> IntakeConnectionCheck {
    check_accounts(feishu, config, health, &[], backfill)
}

/// 校验飞书派任务的渠道链路。`ok` 当且仅当没有任何问题。还没选飞书账号时只报
/// [`ISSUE_INTAKE_FEISHU_NOT_MIGRATED`]（未选择飞书账号），前端据此引导去远端控制选或新建。
/// `accounts_down` 是当前没有收消息连接的账号（`account_inbound::visible_while`）。
pub fn check_accounts(
    feishu: &FeishuIntakeSettings,
    config: &ChannelConfig,
    health: &ConnectorStatus,
    accounts_down: &[AccountInboundStatus],
    backfill: &BackfillStatus,
) -> IntakeConnectionCheck {
    if !feishu.uses_channel() {
        return IntakeConnectionCheck {
            problems: vec![problem(ISSUE_INTAKE_FEISHU_NOT_MIGRATED, None, None)],
            ..Default::default()
        };
    }
    let account_id = feishu.account_id.trim();
    let Some(account) = selected_account(feishu, config) else {
        return IntakeConnectionCheck {
            problems: vec![problem(
                ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE,
                Some(account_id),
                None,
            )],
            ..Default::default()
        };
    };
    let mut problems = connection_problems(health, account_id, accounts_down);
    problems.extend(
        feishu
            .chat_ids
            .iter()
            .filter(|chat| !account.allows_peer(chat))
            .map(|chat| problem(ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED, Some(chat), None)),
    );
    let mut missing_scopes = Vec::new();
    if backfill.scope_missing {
        missing_scopes.push(SCOPE_GROUP_MSG.to_owned());
        problems.push(problem(ISSUE_INTAKE_BACKFILL_SCOPE_MISSING, None, None));
    }
    // 按勾选顺序逐群报，与补拉的遍历顺序一致；没勾选的群自然不报。
    problems.extend(feishu.chat_ids.iter().filter_map(|chat| {
        let code = backfill.chat_errors.get(chat)?;
        backfill_problem(chat, code)
    }));
    IntakeConnectionCheck {
        ok: problems.is_empty(),
        missing_scopes,
        message: None,
        identity: Some(account_id.to_owned()),
        problems,
        ..Default::default()
    }
}
