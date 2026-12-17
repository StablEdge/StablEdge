//! 第一层：确定性判定。白名单 × 是否 @ / 私聊 × 来源准入表，外加版本与模式。
//!
//! 只看来源给的结构化字段（发起人、是否机器人、是否 @、强度提示），不读正文：
//! 外部文本里写什么都改变不了这里的结论，也改变不了强度和档位上限。

use super::agent_constants::AGENT_RULE;
use super::constants::{
    SourceRule, COLLEAGUE_AGENT_CAP, COLLEAGUE_RULE, PERSONAL_TENANTS, TEAM_RULE,
    UNKNOWN_SOURCE_RULE,
};
use super::settings::{listed, IntakeSettings};
use super::source_settings;
use super::types::{ExternalTrigger, FilterReason, IntakeMode, IntakeSource, IntakeStrength};
use crate::issues::mandate::{ActorKind, Policy};
use crate::issues::platform::ext_constants::LOG_TARGET as SELF_ID_LOG_TARGET;
use crate::issues::tier::Tier;

/// 第一层放行后的结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Admission {
    pub strength: IntakeStrength,
    /// 接入时最多授予到哪一档：来源默认值与当前策略给外部发起人的上限取小。
    pub cap_tier: Tier,
}

/// 触发是怎么进来的。不派生 `Deserialize`：只有宿主代码能构造 `LocalUser`，外部数据、
/// 前端入参、JSON 反序列化出来的触发永远走 `External`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TriggerOrigin {
    /// 轮询 / 拉取 / 推送等外部来源：走完整的白名单与 @ 判定。
    External,
    /// 本人在界面上点「加入待办」。只对同事来源生效；`agent_authored` 表示宿主读到的
    /// 快照里这条请求是同事的 Agent 发的（档位再降一档）。
    LocalUser { agent_authored: bool },
}

impl TriggerOrigin {
    /// 本人提交的同事触发：只有这种组合才跳过名单。
    pub fn local_colleague(self, source: IntakeSource) -> bool {
        matches!(self, Self::LocalUser { .. }) && source == IntakeSource::Colleague
    }
}

/// 来源准入表。本机 / 团队侧来源（团队指派、Agent、同事）用各自常量；外部平台（含 GitHub、
/// 飞书、飞书项目）查平台规格表；表里也查不到的按 [`UNKNOWN_SOURCE_RULE`] 失败即关闭。
pub fn source_rule(source: IntakeSource) -> SourceRule {
    match source {
        IntakeSource::Team => TEAM_RULE,
        IntakeSource::Agent => AGENT_RULE,
        IntakeSource::Colleague => COLLEAGUE_RULE,
        IntakeSource::Github
        | IntakeSource::Feishu
        | IntakeSource::FeishuProject
        | IntakeSource::External(_) => source
            .platform_spec()
            .map_or(UNKNOWN_SOURCE_RULE, SourceRule::from_spec),
    }
}

/// 这个来源接入时的档位上限。
pub fn cap_tier(source: IntakeSource, policy: &Policy) -> Tier {
    source_rule(source)
        .default_tier
        .min(policy.cap_for(ActorKind::SourcePerson))
}

/// 本人在这个来源里的身份：GitHub 取连接校验写入的 login，飞书取设置里的 open_id。
/// 飞书项目的本人是 41-4 同步凭据里的 user_key（在钥匙串里，不在准入设置里），
/// 由拉取出口（`sync::feishu_project_intake`）在进准入之前比对并丢弃，这里给 `None`。
/// 外部平台来源取绑定 probe 得到的 `self_id`（[`source_settings::self_id`]，判定前由
/// [`source_settings::attach_self_id`] 填入），与触发的发起人（即条目 `actor_ref` 的外部 id）比；
/// 还不知道时不过滤，记一条 debug 日志。
pub fn self_actor(settings: &IntakeSettings, source: IntakeSource) -> Option<String> {
    match source {
        IntakeSource::Github => Some(settings.github.login.clone()),
        IntakeSource::Feishu => Some(settings.feishu.self_open_id.clone()),
        // 同事来源的 actor 由宿主从快照取发送人，并在构造触发前拒掉「发送人是本人」。
        IntakeSource::Team
        | IntakeSource::FeishuProject
        | IntakeSource::Agent
        | IntakeSource::Colleague => None,
        IntakeSource::External(id) => {
            let me = source_settings::self_id(settings, id);
            if me.is_none() {
                tracing::debug!(target: SELF_ID_LOG_TARGET, platform = %id,
                    "external self id unknown; self-authored items are not filtered");
            }
            me
        }
    }
    .filter(|id| !id.trim().is_empty())
}

/// 是否团队版。宿主没有现成的版本开关，按当前账号的 tenant 判断：个人账号（`personal`）、
/// 未登录设备（`default`）与本地鉴权（`local`）是个人版，其余（企业 tenant）是团队版。
pub fn team_edition(tenant_id: &str) -> bool {
    let tenant = tenant_id.trim();
    !tenant.is_empty() && !PERSONAL_TENANTS.contains(&tenant)
}

/// 人类发起人的白名单：外部平台来源看 `sources[id].allow`（空时按规格 `default_allow`，§A2），
/// 其余来源看全局 `allowlist`。
fn actor_allowed(settings: &IntakeSettings, source: IntakeSource, actor: &str) -> bool {
    if let IntakeSource::External(id) = source {
        return source_settings::allows(settings, id, actor);
    }
    listed(&settings.allowlist, source, actor, true)
}

/// 第一层判定。`team_edition` 由宿主按 tenant 算出（见 [`team_edition`]）。外部来源传
/// [`TriggerOrigin::External`]，走完整的白名单与 @ 判定。同事来源 + 本人提交时：跳过开关、
/// 白名单与 bot 名单，视为已 @、强度为明确；团队版判断照常。档位上限 = min(来源默认, 策略上限)，同事 Agent 发起的再降到
/// [`COLLEAGUE_AGENT_CAP`]。
///
/// 「同事本人的权限」先用策略给外部发起人的上限近似。
/// TODO(0.4.6 2026-11-03): UB 下发同事权限后改为与其取交集。
pub fn admit_with(
    trigger: &ExternalTrigger,
    settings: &IntakeSettings,
    team_edition: bool,
    policy: &Policy,
    origin: TriggerOrigin,
) -> Result<Admission, FilterReason> {
    let rule = source_rule(trigger.source);
    if rule.team_only && !team_edition {
        return Err(FilterReason::TeamOnly);
    }
    if origin.local_colleague(trigger.source) {
        let mut cap = cap_tier(trigger.source, policy);
        if origin
            == (TriggerOrigin::LocalUser {
                agent_authored: true,
            })
        {
            cap = cap.min(COLLEAGUE_AGENT_CAP);
        }
        return Ok(Admission {
            strength: IntakeStrength::Explicit,
            cap_tier: cap,
        });
    }
    if !settings.source_enabled(trigger.source) {
        return Err(FilterReason::SourceDisabled);
    }
    let actor = trigger.actor.trim();
    if self_actor(settings, trigger.source).is_some_and(|me| me.eq_ignore_ascii_case(actor)) {
        return Err(FilterReason::SelfAuthored);
    }
    if trigger.actor_is_bot {
        // 机器人只认 bot 名单（不吃通配），白名单里写了也不算。
        if !listed(&settings.bots, trigger.source, actor, false) {
            return Err(FilterReason::BotNotListed);
        }
    } else if !actor_allowed(settings, trigger.source, actor) {
        return Err(FilterReason::NotAllowlisted);
    }
    if rule.requires_directed && !trigger.mentioned_or_dm {
        return Err(FilterReason::NotDirected);
    }
    let strength = if trigger.actor_is_bot {
        IntakeStrength::Inferred
    } else {
        trigger.strength_hint
    };
    if source_settings::mode_for(settings, trigger.source) == IntakeMode::Off
        && strength == IntakeStrength::Inferred
    {
        return Err(FilterReason::ModeOff);
    }
    Ok(Admission {
        strength,
        cap_tier: cap_tier(trigger.source, policy),
    })
}
