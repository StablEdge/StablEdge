use super::*;
use crate::channel::generated_inbound::ChannelProvider;
use std::sync::Mutex;

/// 记下看到的信号，并按预设回答是否认领。
struct Recorder {
    seen: Mutex<Vec<InboundSignal>>,
    answer: Claim,
}

impl Default for Recorder {
    fn default() -> Self {
        Self::answering(Claim::Observed)
    }
}

impl Recorder {
    fn answering(answer: Claim) -> Self {
        Self {
            seen: Mutex::new(Vec::new()),
            answer,
        }
    }

    fn count(&self) -> usize {
        self.seen.lock().unwrap().len()
    }
}

impl IntakeHook for Recorder {
    fn on_inbound(&self, signal: &InboundSignal) -> Claim {
        self.seen.lock().unwrap().push(signal.clone());
        self.answer
    }
}

/// 会话已放行时的分发；局部定义遮住 glob 引入的同名函数。
fn dispatch_to(hook: Option<&dyn IntakeHook>, event: &ChannelInboundEvent) -> Option<Hold> {
    super::dispatch_to(hook, event, true)
}

fn runs_turn(hook: Option<&dyn IntakeHook>, event: &ChannelInboundEvent) -> bool {
    dispatch_to(hook, event).is_none()
}

fn event(sender: serde_json::Value) -> ChannelInboundEvent {
    ChannelInboundEvent {
        schema_version: 1,
        event_id: "slack:C1:171.2".into(),
        provider: ChannelProvider::Slack,
        account_id: "A1".into(),
        peer: serde_json::json!({
            "type": "channel", "id": "C1", "thread": "171.1", "workspace": "T1"
        }),
        sender,
        message: serde_json::json!({
            "type": "text", "text": "看看这个", "id": "171.2",
            "permalink": "https://x.slack.com/archives/C1/p1712", "mentioned": true
        }),
        reply_target: serde_json::json!({}),
        received_at: 1,
    }
}

/// 飞书群里一条 @ 了机器人的消息（账号 id 就是 app_id）。字段经 setter 写入，测试同样不写裸 key。
fn lark_group(sender: &str) -> ChannelInboundEvent {
    let mut event = ChannelInboundEvent {
        schema_version: 1,
        event_id: "lark:om_1".into(),
        provider: ChannelProvider::Lark,
        account_id: "cli_app".into(),
        peer: serde_json::json!({"type": "group", "id": "oc_team"}),
        sender: serde_json::json!({"id": sender}),
        message: serde_json::json!({"type": "text", "text": "帮忙看下构建失败"}),
        reply_target: serde_json::json!({}),
        received_at: 1,
    };
    assert!(event.set_message_id("om_1"));
    assert!(event.set_message_mentioned(true));
    assert!(event.set_message_create_time_ms(1_000));
    event
}

#[test]
fn every_parsed_event_reaches_the_hook_with_generic_fields() {
    let recorder = Recorder::default();
    let human = event(serde_json::json!({"id": "U1", "name": "alice"}));
    assert!(runs_turn(Some(&recorder), &human));
    let seen = recorder.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    let signal = &seen[0];
    assert_eq!(signal.provider, "slack");
    assert_eq!(signal.workspace.as_deref(), Some("T1"));
    assert_eq!(signal.conversation, "C1");
    assert_eq!(signal.thread.as_deref(), Some("171.1"));
    assert_eq!(signal.message_id.as_deref(), Some("171.2"));
    assert_eq!(signal.sender_name.as_deref(), Some("alice"));
    assert!(signal.is_mention && !signal.is_dm && !signal.is_bot && !signal.is_backfill);
}

#[test]
fn bot_messages_are_observed_but_never_run_a_turn() {
    let recorder = Recorder::default();
    let bot = event(serde_json::json!({"id": "B9", "is_bot": true}));
    assert!(!runs_turn(Some(&recorder), &bot));
    assert_eq!(recorder.count(), 1, "钩子仍然要看到它");
    // 没装钩子时也一样不跑：死循环与钩子装没装无关。
    assert!(!runs_turn(None, &bot));
}

#[test]
fn channel_chatter_without_a_mention_is_observed_only() {
    let mut chatter = event(serde_json::json!({"id": "U1"}));
    assert!(chatter.set_message_mentioned(false));
    assert!(!runs_turn(None, &chatter));
    // 私聊不需要 @。
    chatter.peer["type"] = serde_json::json!("dm");
    assert!(runs_turn(None, &chatter));
    // 不在 reports_mention 表里的渠道（Slack）缺这个字段时照常跑，保持原口径。
    let mut legacy = event(serde_json::json!({"id": "U1"}));
    legacy.message = serde_json::json!({"text": "hi"});
    assert!(runs_turn(None, &legacy));
}

#[test]
fn missing_fields_degrade_to_absent_instead_of_rejecting() {
    let mut bare = event(serde_json::json!({"id": "U1"}));
    bare.peer = serde_json::json!({"type": "dm", "id": "D1"});
    bare.message = serde_json::json!({"text": "hi"});
    let signal = signal(&bare);
    assert!(signal.is_dm && !signal.is_mention && !signal.is_backfill);
    assert_eq!(signal.thread, None);
    assert_eq!(signal.root_id, None);
    assert_eq!(signal.create_time_ms, None);
    assert_eq!(signal.workspace, None);
}

#[test]
fn claimed_messages_never_run_a_turn_but_observed_ones_do() {
    let claimer = Recorder::answering(Claim::Claimed);
    let message = lark_group("ou_alice");
    assert_eq!(dispatch_to(Some(&claimer), &message), Some(Hold::Claimed));
    assert_eq!(claimer.count(), 1);
    let observer = Recorder::default();
    assert!(runs_turn(Some(&observer), &message));
}

#[test]
fn a_claimed_message_redelivered_as_duplicate_still_runs_no_turn() {
    // (a) 任务群里的 @ 一律认领，与准入结果（Queued / Duplicate / Filtered）无关：钩子对重投
    // 和补拉撞上的同一条消息给出同样的回答，远端对话不会因为"已经入列过"而补跑一轮。
    let claimer = Recorder::answering(Claim::Claimed);
    let live = lark_group("ou_alice");
    let mut redelivered = live.clone();
    redelivered.event_id = "lark:om_1:redelivery".into();
    assert!(!runs_turn(Some(&claimer), &live));
    assert!(!runs_turn(Some(&claimer), &redelivered));
    let mut backfilled = live.clone();
    assert!(backfilled.set_message_backfill(true));
    assert!(!runs_turn(Some(&claimer), &backfilled));
    assert_eq!(claimer.count(), 3);
}

#[test]
fn an_outsider_mentioning_the_bot_in_a_task_group_runs_no_turn() {
    // (b) 白名单以外的人在任务群里 @ 机器人：准入过滤掉，但钩子仍认领，远端对话不跑。
    let claimer = Recorder::answering(Claim::Claimed);
    let outsider = lark_group("ou_stranger");
    assert_eq!(dispatch_to(Some(&claimer), &outsider), Some(Hold::Claimed));
}

#[test]
fn lark_bot_senders_never_run_a_turn_even_when_mentioning_the_bot() {
    let recorder = Recorder::default();
    let mut ci_bot = lark_group("cli_other_app");
    assert!(ci_bot.set_sender_is_bot(true));
    assert_eq!(dispatch_to(Some(&recorder), &ci_bot), Some(Hold::Bot));
    let seen = recorder.seen.lock().unwrap();
    assert!(seen[0].is_bot, "议题收件要按 bot 名单处理它");
}

#[test]
fn backfilled_events_never_run_a_turn_on_any_provider() {
    let recorder = Recorder::default();
    let mut history = lark_group("ou_alice");
    assert!(history.set_message_backfill(true));
    assert_eq!(dispatch_to(Some(&recorder), &history), Some(Hold::Backfill));
    assert!(recorder.seen.lock().unwrap()[0].is_backfill);
    // 不在 reports_mention 表里的渠道、私聊里也一样。
    let mut dm = event(serde_json::json!({"id": "U1"}));
    dm.peer["type"] = serde_json::json!("dm");
    assert!(dm.set_message_backfill(true));
    assert_eq!(dispatch_to(None, &dm), Some(Hold::Backfill));
    // 显式 false 等于实时消息。
    let mut live = event(serde_json::json!({"id": "U1"}));
    assert!(live.set_message_backfill(false));
    assert!(runs_turn(None, &live));
}

#[test]
fn a_backfill_field_of_the_wrong_type_counts_as_backfill() {
    let mut garbled = lark_group("ou_alice");
    garbled.message[crate::channel::generated_inbound::MESSAGE_BACKFILL_FIELD] =
        serde_json::json!("yes");
    assert_eq!(dispatch_to(None, &garbled), Some(Hold::Backfill));
    assert!(signal(&garbled).is_backfill);
    let mut slack = event(serde_json::json!({"id": "U1"}));
    slack.message[crate::channel::generated_inbound::MESSAGE_BACKFILL_FIELD] = serde_json::json!(1);
    assert_eq!(dispatch_to(None, &slack), Some(Hold::Backfill));
}

#[test]
fn lark_group_messages_without_mentioned_fail_closed() {
    // 连接器没取到机器人 open_id（BOT_INFO_FAILED）时群消息不带 mentioned：按没 @ 处理。
    let mut unknown = lark_group("ou_alice");
    unknown.message = serde_json::json!({"type": "text", "text": "大家好"});
    assert_eq!(dispatch_to(None, &unknown), Some(Hold::NotMentioned));
    // 类型不对同样按没 @。
    let mut garbled = lark_group("ou_alice");
    garbled.message[crate::channel::generated_inbound::MESSAGE_MENTIONED_FIELD] =
        serde_json::json!("true");
    assert_eq!(dispatch_to(None, &garbled), Some(Hold::NotMentioned));
    // 开了 group_msg 后推来的群闲聊（mentioned=false），以及只 @所有人（连接器给 false）。
    let mut chatter = lark_group("ou_alice");
    assert!(chatter.set_message_mentioned(false));
    assert_eq!(dispatch_to(None, &chatter), Some(Hold::NotMentioned));
    // @ 了机器人的群消息照常跑。
    assert!(runs_turn(None, &lark_group("ou_alice")));
}

#[test]
fn lark_direct_messages_need_no_mention() {
    let mut dm = lark_group("ou_alice");
    dm.peer = serde_json::json!({"type": "dm", "id": "oc_dm"});
    dm.message = serde_json::json!({"type": "text", "text": "hi"});
    assert!(runs_turn(None, &dm));
}

#[test]
fn messages_from_this_account_itself_are_neither_claimed_nor_run() {
    // actor 等于本账号 app_id：连接器已丢弃，宿主兜底——不抄送钩子，所以也不可能被认领。
    let claimer = Recorder::answering(Claim::Claimed);
    let own = lark_group("cli_app");
    assert_eq!(dispatch_to(Some(&claimer), &own), Some(Hold::SelfAuthored));
    assert_eq!(claimer.count(), 0);
    // 其他渠道的账号 id 不是发送者身份，同值也不按本机器人处理。
    let mut slack = event(serde_json::json!({"id": "A1"}));
    slack.account_id = "A1".into();
    assert!(runs_turn(None, &slack));
}

#[test]
fn the_hook_learns_whether_the_peer_is_still_admitted() {
    let recorder = Recorder::default();
    let message = lark_group("ou_alice");
    super::dispatch_to(Some(&recorder), &message, false);
    super::dispatch_to(Some(&recorder), &message, true);
    let seen = recorder.seen.lock().unwrap();
    assert!(!seen[0].peer_allowed && seen[1].peer_allowed);
    assert!(!signal(&message).peer_allowed, "只由宿主按配置补上");
}

#[test]
fn peer_allowed_uses_the_inbound_allowlist() {
    use crate::channel::config::{ConnectorAccountConfig, ConnectorProvider};
    let mut config = ChannelConfig {
        enabled: true,
        accounts: vec![ConnectorAccountConfig {
            provider: ConnectorProvider::Lark,
            account_id: "cli_app".into(),
            enabled: true,
            permission: Default::default(),
            allow_send_files: false,
            peer_approval: Default::default(),
            outbound_peer_allowlist: vec!["oc_team".into()],
            model_key: None,
            proxy_url: None,
        }],
    };
    let message = lark_group("ou_alice");
    assert!(peer_allowed(&config, &message));
    config.accounts[0].outbound_peer_allowlist.clear();
    assert!(!peer_allowed(&config, &message), "撤销放行后即为 false");
}

#[test]
fn lark_signal_exposes_root_and_create_time_without_a_thread() {
    let mut reply = lark_group("ou_alice");
    assert!(reply.set_message_root_id("om_root"));
    let signal = signal(&reply);
    assert_eq!(signal.provider, "lark");
    assert_eq!(signal.thread, None, "飞书不带 peer.thread");
    assert_eq!(signal.root_id.as_deref(), Some("om_root"));
    assert_eq!(signal.create_time_ms, Some(1_000));
    assert_eq!(signal.message_id.as_deref(), Some("om_1"));
    assert!(signal.is_mention && !signal.is_dm);
}
