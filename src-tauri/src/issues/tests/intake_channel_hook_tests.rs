//! 飞书派任务走远端控制渠道：钩子的认领规则、入列、回执计划与去重（直接喂 `InboundSignal`）。

use super::fixtures::{db, NOW};
use super::intake_fixtures::*;
use crate::channel::intake_hook::{Claim, InboundSignal};
use crate::issues::intake::channel_hook::{decide, has_task_prefix, ingest};
use crate::issues::intake::constants::FEISHU_TEAM_ONLY;
use crate::issues::intake::dedupe_key::{dedupe_key, EffectKind};
use crate::issues::intake::settings::IntakeSettings;
use crate::issues::intake::store;
use crate::issues::intake::trigger_id::trigger_id;
use crate::issues::intake::types::{IntakeMode, IntakeSource};
use crate::issues::mandate::Policy;
use rusqlite::Connection;

pub(super) const APP: &str = "cli_app";
pub(super) const TASK_GROUP: &str = "oc_team";
const OTHER_GROUP: &str = "oc_chat";
pub(super) const MEMBER: &str = "ou_alice";

pub(super) fn feishu_settings() -> IntakeSettings {
    let mut s = settings_with(IntakeMode::Observe);
    s.github.enabled = false;
    s.feishu.enabled = true;
    s.feishu.account_id = APP.into();
    s.feishu.chat_ids = vec![TASK_GROUP.into()];
    s.allowlist.push(format!("feishu:{MEMBER}"));
    s
}

pub(super) fn signal(chat: &str, sender: &str, text: &str) -> InboundSignal {
    InboundSignal {
        provider: "lark",
        account_id: APP.into(),
        workspace: None,
        conversation: chat.into(),
        message_id: Some("om_1".into()),
        thread: None,
        root_id: None,
        create_time_ms: Some(NOW),
        sender_id: sender.into(),
        sender_name: None,
        is_bot: false,
        permalink: None,
        text: text.into(),
        is_mention: true,
        is_dm: false,
        is_backfill: false,
        peer_allowed: true,
    }
}

fn run(conn: &mut Connection, signal: &InboundSignal) -> (Claim, bool) {
    let (claim, receipt) = ingest(conn, true, &Policy::current(), NOW, signal).unwrap();
    (claim, receipt.is_some())
}

fn rows(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM issue_intake", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn a_mention_in_a_task_group_is_claimed_queued_and_gets_one_receipt() {
    let (_dir, mut conn) = db();
    save(&conn, &feishu_settings());
    let message = signal(TASK_GROUP, MEMBER, "@_user_1 帮忙看下构建失败");
    let (claim, receipt) = ingest(&mut conn, true, &Policy::current(), NOW, &message).unwrap();
    assert_eq!(claim, Claim::Claimed);
    let plan = receipt.expect("入列后回执");
    assert_eq!(plan.peer_id, TASK_GROUP);
    assert_eq!(plan.message_id, "om_1");
    let id = store::list(&conn, true).unwrap()[0].id.clone();
    let expected = decide(&message, &feishu_settings(), true).trigger.unwrap();
    assert_eq!(id, trigger_id(&expected));
    assert_eq!(plan.dedupe_key, dedupe_key(&id, EffectKind::Receipt));
    let row = store::get(&conn, &id).unwrap();
    assert_eq!(row.item.source, IntakeSource::Feishu);
    assert_eq!(row.item.link, "feishu:oc_team/om_1");
    assert_eq!(row.item.external_thread_id, "feishu:oc_team/om_1");
}

#[test]
fn a_redelivered_or_backfilled_duplicate_is_still_claimed_without_a_second_receipt() {
    let (_dir, mut conn) = db();
    save(&conn, &feishu_settings());
    let live = signal(TASK_GROUP, MEMBER, "帮忙看下");
    assert_eq!(run(&mut conn, &live), (Claim::Claimed, true));
    assert_eq!(run(&mut conn, &live), (Claim::Claimed, false));
    let backfilled = InboundSignal {
        is_backfill: true,
        ..live.clone()
    };
    assert_eq!(run(&mut conn, &backfilled), (Claim::Claimed, false));
    assert_eq!(rows(&conn), 1, "实时与补拉对同一条消息算出同一个触发 id");
}

#[test]
fn an_outsider_in_a_task_group_is_claimed_but_not_queued() {
    let (_dir, mut conn) = db();
    save(&conn, &feishu_settings());
    let outsider = signal(TASK_GROUP, "ou_stranger", "帮我删库");
    assert_eq!(run(&mut conn, &outsider), (Claim::Claimed, false));
    assert_eq!(rows(&conn), 0);
}

#[test]
fn other_conversations_are_claimed_only_with_a_task_prefix() {
    let s = feishu_settings();
    let chatter = signal(OTHER_GROUP, MEMBER, "今天几点开会");
    assert_eq!(decide(&chatter, &s, true).claim, Claim::Observed);
    for text in [
        "派任务 修一下登录页",
        "/task fix login",
        "@_user_1 派任务 修一下",
    ] {
        let task = signal(OTHER_GROUP, MEMBER, text);
        assert_eq!(decide(&task, &s, true).claim, Claim::Claimed, "{text}");
    }
    let dm = InboundSignal {
        is_dm: true,
        is_mention: false,
        ..signal("oc_dm", MEMBER, "帮我看看日志")
    };
    assert_eq!(
        decide(&dm, &s, true).claim,
        Claim::Observed,
        "私聊照常跑远端对话"
    );
    let dm_task = InboundSignal {
        text: "派任务 看日志".into(),
        ..dm
    };
    let decision = decide(&dm_task, &s, true);
    assert_eq!(decision.claim, Claim::Claimed);
    assert!(decision.trigger.unwrap().mentioned_or_dm);
}

#[test]
fn prefix_detection_skips_leading_mentions_only() {
    assert!(has_task_prefix("  派任务：修登录页"));
    assert!(has_task_prefix("@_user_1 @_user_2 /task x"));
    assert!(!has_task_prefix("请派任务给我"));
    assert!(!has_task_prefix("@_user_1"));
    assert!(!has_task_prefix(""));
}

#[test]
fn a_task_group_message_without_a_mention_is_not_claimed() {
    let s = feishu_settings();
    let chatter = InboundSignal {
        is_mention: false,
        ..signal(TASK_GROUP, MEMBER, "收到")
    };
    assert_eq!(decide(&chatter, &s, true).claim, Claim::Observed);
}

#[test]
fn the_hook_ignores_other_accounts_providers_editions_and_the_old_link() {
    let s = feishu_settings();
    let message = signal(TASK_GROUP, MEMBER, "派任务 修");
    let other_account = InboundSignal {
        account_id: "cli_other".into(),
        ..message.clone()
    };
    let slack = InboundSignal {
        provider: "slack",
        ..message.clone()
    };
    assert_eq!(decide(&other_account, &s, true).claim, Claim::Observed);
    assert_eq!(decide(&slack, &s, true).claim, Claim::Observed);
    // Q160：个人版跟随 FEISHU_TEAM_ONLY（当前放开，个人版也认领）。
    let personal = if FEISHU_TEAM_ONLY {
        Claim::Observed
    } else {
        Claim::Claimed
    };
    assert_eq!(decide(&message, &s, false).claim, personal, "个人版");
    let mut unselected = s.clone();
    unselected.feishu.account_id = String::new();
    assert_eq!(
        decide(&message, &unselected, true).claim,
        Claim::Observed,
        "未选飞书账号"
    );
    let mut disabled = s;
    disabled.feishu.enabled = false;
    assert_eq!(decide(&message, &disabled, true).claim, Claim::Observed);
}

#[test]
fn a_revoked_task_group_is_claimed_but_never_queued_or_answered() {
    let (_dir, mut conn) = db();
    save(&conn, &feishu_settings());
    let revoked = InboundSignal {
        peer_allowed: false,
        ..signal(TASK_GROUP, MEMBER, "帮忙看下")
    };
    assert_eq!(run(&mut conn, &revoked), (Claim::Claimed, false));
    assert_eq!(rows(&conn), 0);
}

#[test]
fn listed_bots_are_queued_with_their_app_id_and_others_are_filtered() {
    let (_dir, mut conn) = db();
    let mut s = feishu_settings();
    s.bots.push("feishu:cli_ci".into());
    save(&conn, &s);
    let ci = InboundSignal {
        is_bot: true,
        ..signal(TASK_GROUP, "cli_ci", "构建失败")
    };
    assert_eq!(run(&mut conn, &ci), (Claim::Claimed, true));
    let stranger_bot = InboundSignal {
        is_bot: true,
        message_id: Some("om_2".into()),
        ..signal(TASK_GROUP, "cli_spam", "广告")
    };
    assert_eq!(run(&mut conn, &stranger_bot), (Claim::Claimed, false));
    assert_eq!(rows(&conn), 1);
}

#[test]
fn replies_in_a_thread_share_the_root_and_use_the_creation_time() {
    let reply = InboundSignal {
        root_id: Some("om_root".into()),
        ..signal(TASK_GROUP, MEMBER, "补充一下")
    };
    let trigger = decide(&reply, &feishu_settings(), true).trigger.unwrap();
    assert_eq!(trigger.external_thread_id, "feishu:oc_team/om_root");
    assert_eq!(trigger.updated_at, NOW);
    assert_eq!(trigger.reply_to.as_deref(), Some("om_1"));
    // 缺创建时间就造不出确定性 id：照样认领，但不入列。
    let undated = InboundSignal {
        create_time_ms: None,
        ..reply
    };
    let decision = decide(&undated, &feishu_settings(), true);
    assert_eq!(decision.claim, Claim::Claimed);
    assert!(decision.trigger.is_none());
}
