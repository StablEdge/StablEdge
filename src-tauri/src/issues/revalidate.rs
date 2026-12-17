//! 授权重校：给任务四十复用的独立入口，纯函数，不读库。
//!
//! 调用时机：唤醒已结束的任务前；越档动作前（不通过就拒绝并转「等我审」）。
//! 策略变化本身不改授权，只给运行中的任务投递一条「策略已变」通知；下一次越档时这里会因
//! 策略版本不同而拒绝。

use super::codes::ReasonCode;
use super::mandate::{Mandate, Policy};
use super::tier::Tier;

/// 授权 `mandate` 在策略 `current_policy` 下能否做 `action_tier` 这一档的动作。
/// 按下面的顺序检查，第一条不满足的原因即返回。
pub fn revalidate(
    mandate: Option<&Mandate>,
    action_tier: Tier,
    current_policy: &Policy,
) -> Result<(), ReasonCode> {
    let mandate = mandate.ok_or(ReasonCode::NoMandate)?;
    if mandate.revoked {
        return Err(ReasonCode::Revoked);
    }
    if !action_tier.grantable() {
        return Err(ReasonCode::NeverGrantable);
    }
    if mandate.policy_version != current_policy.version() {
        return Err(ReasonCode::PolicyChanged);
    }
    if !current_policy.allows(mandate.max_tier)
        || mandate.max_tier > current_policy.cap_for(mandate.actor.kind())
    {
        return Err(ReasonCode::ExceedsPolicy);
    }
    if action_tier > mandate.max_tier {
        return Err(ReasonCode::TierExceeded);
    }
    if action_tier.gated() && !mandate.explicit {
        return Err(ReasonCode::InferredTooWeak);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::issues::mandate::{Actor, ActorKind};

    fn mandate(policy: &Policy, max_tier: Tier) -> Mandate {
        Mandate {
            id: "m".into(),
            issue_id: "i".into(),
            actor: Actor::SelfUser,
            explicit: true,
            max_tier,
            policy_version: policy.version(),
            scope_note: String::new(),
            revoked: false,
            created_at: 0,
        }
    }

    #[test]
    fn passes_within_tier_and_rejects_above() {
        let policy = Policy::current();
        let m = mandate(&policy, Tier::PushPr);
        assert_eq!(revalidate(Some(&m), Tier::PushPr, &policy), Ok(()));
        assert_eq!(revalidate(Some(&m), Tier::Commit, &policy), Ok(()));
        assert_eq!(
            revalidate(Some(&m), Tier::Merge, &policy),
            Err(ReasonCode::TierExceeded)
        );
        assert_eq!(
            revalidate(None, Tier::ReadOnly, &policy),
            Err(ReasonCode::NoMandate)
        );
    }

    #[test]
    fn production_is_never_granted() {
        let policy = Policy::current();
        let m = mandate(&policy, Tier::ExternalMessage);
        assert_eq!(
            revalidate(Some(&m), Tier::Production, &policy),
            Err(ReasonCode::NeverGrantable)
        );
    }

    #[test]
    fn revoked_and_inferred_are_rejected() {
        let policy = Policy::current();
        let mut m = mandate(&policy, Tier::Merge);
        m.revoked = true;
        assert_eq!(
            revalidate(Some(&m), Tier::ReadOnly, &policy),
            Err(ReasonCode::Revoked)
        );
        m.revoked = false;
        m.explicit = false;
        assert_eq!(
            revalidate(Some(&m), Tier::PushPr, &policy),
            Err(ReasonCode::InferredTooWeak)
        );
        assert_eq!(revalidate(Some(&m), Tier::Commit, &policy), Ok(()));
    }

    #[test]
    fn policy_change_blocks_until_regranted() {
        let old = Policy::current();
        let m = mandate(&old, Tier::PushPr);
        let mut new = Policy::current();
        new.source_caps = vec![(ActorKind::SelfUser, Tier::Commit)];
        assert_ne!(old.version(), new.version());
        assert_eq!(
            revalidate(Some(&m), Tier::Commit, &new),
            Err(ReasonCode::PolicyChanged)
        );
        let regranted = mandate(&new, Tier::PushPr);
        assert_eq!(
            revalidate(Some(&regranted), Tier::Commit, &new),
            Err(ReasonCode::ExceedsPolicy)
        );
    }

    #[test]
    fn policy_version_is_stable_for_same_policy() {
        assert_eq!(Policy::current().version(), Policy::current().version());
        let mut bumped = Policy::current();
        bumped.rule_version += 1;
        assert_ne!(bumped.version(), Policy::current().version());
    }
}
