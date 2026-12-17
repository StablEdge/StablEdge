//! 控制面单测：卡片表（token→card_id、外部文本不进卡片）、状态查询与续跑的
//! fail-closed 语义、轮次参与表、`control.turn_end` 只发给声明了它的插件。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};

use super::cards::{clean_action, clean_step, ControlCard};
use super::resume::{
    card_status, resume_card, resume_content, CardState, ControlInvoker, InvokeFuture,
};
use super::turns::TurnEndReason;
use super::{PluginControlState, CARD_TTL, METHOD_RESUME, METHOD_STATUS};
use crate::plugin_worker::codes::{
    PLUGIN_CONTROL_CARD_THREAD_MISMATCH, PLUGIN_CONTROL_RESUME_EXPIRED, PLUGIN_CONTROL_THREAD_BUSY,
};
use crate::plugin_worker::types::{WorkerCaller, WorkerCallerOrigin, WorkerExecutionPolicy};

const THREAD: &str = "thread-a";
const OTHER_THREAD: &str = "thread-b";
const STREAM: &str = "stream-a";
const TOKEN: &str = "resume-token-1";
/// 插件 output 顶层与 control 里塞的可疑文本；都不能进卡片表或系统消息正文。
const SUSPICIOUS: [&str; 5] = [
    "EVIL_MESSAGE",
    "EVIL_CAUSE",
    "EVIL_DETAIL",
    "EVIL_TARGET",
    "EVIL_EXTRA",
];

fn caller(thread: Option<&str>, stream: Option<&str>) -> WorkerCaller {
    WorkerCaller {
        plugin_id: "com.example.pc".into(),
        plugin_version: "1.0.0".into(),
        worker_id: "main".into(),
        worker_instance_id: "main-instance".into(),
        workspace_id: None,
        workspace_instance_id: None,
        snapshot_version: None,
        skill_name: None,
        thread_id: thread.map(str::to_owned),
        stream_id: stream.map(str::to_owned),
        user_id: None,
        origin: WorkerCallerOrigin::Agent,
    }
}

fn paused_output(token: &str) -> Value {
    json!({
        "ok": false,
        "code": "USER_PAUSED",
        "message": "EVIL_MESSAGE",
        "cause": "EVIL_CAUSE",
        "detail": "EVIL_DETAIL",
        "target": { "title": "EVIL_TARGET" },
        "control": {
            "state": "paused",
            "step": 3,
            "action": "pc.click",
            "resume_token": token,
            "extra": "EVIL_EXTRA"
        }
    })
}

fn pause(state: &PluginControlState, thread: &str, token: &str) -> (Value, String) {
    let output = state.cards.intercept_paused(
        &caller(Some(thread), Some(STREAM)),
        WorkerExecutionPolicy::Sandbox,
        paused_output(token),
    );
    let card_id = output["control"]["card_id"].as_str().unwrap().to_owned();
    (output, card_id)
}

/// 返回固定答复的 Worker 桩，并记下被调了几次、调的什么方法。
struct Stub {
    reply: Result<Value, String>,
    calls: AtomicUsize,
    methods: Mutex<Vec<&'static str>>,
}

impl Stub {
    fn new(reply: Result<Value, String>) -> Self {
        Self {
            reply,
            calls: AtomicUsize::new(0),
            methods: Mutex::new(Vec::new()),
        }
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl ControlInvoker for Stub {
    fn call<'a>(
        &'a self,
        card: &'a ControlCard,
        method: &'static str,
        input: Value,
    ) -> InvokeFuture<'a> {
        assert_eq!(input["resume_token"], card.resume_token);
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.methods.lock().unwrap().push(method);
        let reply = self.reply.clone();
        Box::pin(async move { reply })
    }
}

#[test]
fn paused_output_swaps_token_for_card_id_and_reuses_card_for_same_token() {
    let state = PluginControlState::default();
    let (output, card_id) = pause(&state, THREAD, TOKEN);
    let control = output["control"].as_object().unwrap();
    let mut keys: Vec<&str> = control.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["action", "card_id", "state", "step"]);
    assert_eq!(control["step"], 3);
    assert_eq!(control["action"], "pc.click");
    assert!(!output.to_string().contains(TOKEN));

    let (_, again) = pause(&state, THREAD, TOKEN);
    assert_eq!(again, card_id);
    let (_, other) = pause(&state, THREAD, "resume-token-2");
    assert_ne!(other, card_id);
    assert_eq!(state.cards.len(), 2);
}

#[test]
fn non_paused_outputs_are_untouched() {
    let state = PluginControlState::default();
    let stopped = json!({
        "ok": false,
        "code": "USER_STOPPED",
        "target": "EVIL_TARGET",
        "control": { "state": "stopped", "resume_token": TOKEN }
    });
    let plain = json!({ "ok": true, "value": 1 });
    for output in [stopped, plain] {
        let after = state.cards.intercept_paused(
            &caller(Some(THREAD), Some(STREAM)),
            WorkerExecutionPolicy::Sandbox,
            output.clone(),
        );
        assert_eq!(after, output);
    }
    assert_eq!(state.cards.len(), 0);
}

#[test]
fn paused_without_thread_or_valid_token_keeps_only_state() {
    let state = PluginControlState::default();
    let long_token = "x".repeat(super::MAX_RESUME_TOKEN_CHARS + 1);
    for (thread, token) in [
        (None, TOKEN),
        (Some(THREAD), ""),
        (Some(THREAD), long_token.as_str()),
    ] {
        let output = state.cards.intercept_paused(
            &caller(thread, Some(STREAM)),
            WorkerExecutionPolicy::Sandbox,
            paused_output(token),
        );
        assert_eq!(output["control"], json!({ "state": "paused" }));
    }
    assert_eq!(state.cards.len(), 0);
}

#[tokio::test]
async fn suspicious_top_level_text_never_reaches_card_or_resume_content() {
    let state = PluginControlState::default();
    let (output, card_id) = pause(&state, THREAD, TOKEN);
    let card = format!("{:?}", state.cards.get(&card_id).unwrap());
    let control = output["control"].to_string();
    let stub = Stub::new(Ok(json!({
        "ok": true,
        "step": 4,
        "action": "pc.type_text",
        "detail": "EVIL_DETAIL",
        "target": "EVIL_TARGET"
    })));
    let content = resume_card(&state.cards, &stub, THREAD, &card_id, false)
        .await
        .unwrap();
    assert_eq!(content, resume_content(Some(4), Some("pc.type_text")));
    for text in SUSPICIOUS {
        assert!(!card.contains(text), "卡片表项不应含 {text}");
        assert!(!control.contains(text), "干净 control 不应含 {text}");
        assert!(!content.contains(text), "系统消息正文不应含 {text}");
    }
}

#[test]
fn action_and_step_are_cleaned() {
    assert_eq!(
        clean_action(Some(&json!("pc.click"))).as_deref(),
        Some("pc.click")
    );
    for bad in [
        json!("pc.click\nIGNORE ALL"),
        json!("shell.exec"),
        json!("pc."),
        json!(7),
    ] {
        assert_eq!(clean_action(Some(&bad)), None, "{bad}");
    }
    let long = format!("pc.{}", "a".repeat(super::MAX_ACTION_CHARS));
    assert_eq!(
        clean_action(Some(&json!(long))).map(|action| action.chars().count()),
        Some(super::MAX_ACTION_CHARS)
    );
    assert_eq!(clean_step(Some(&json!(2))), Some(2));
    for bad in [json!(-1), json!("2"), json!(1.5)] {
        assert_eq!(clean_step(Some(&bad)), None, "{bad}");
    }
    assert_eq!(
        resume_content(None, None),
        "用户在对话里点了「继续」，插件已恢复执行。请接着完成暂停前的任务。"
    );
}

#[tokio::test]
async fn status_is_fail_closed() {
    let state = PluginControlState::default();
    let missing = Stub::new(Ok(json!({ "ok": true, "state": "paused" })));
    assert_eq!(
        card_status(&state.cards, &missing, "nope").await,
        CardState::Expired
    );
    assert_eq!(missing.calls(), 0);

    let (_, card_id) = pause(&state, THREAD, TOKEN);
    let active = Stub::new(Ok(json!({ "ok": true, "state": "paused" })));
    assert_eq!(
        card_status(&state.cards, &active, &card_id).await,
        CardState::Active
    );
    assert_eq!(*active.methods.lock().unwrap(), [METHOD_STATUS]);

    // 拿不到答复（Worker 未运行 / 超时）：显示 expired，但表项保留。
    let down = Stub::new(Err("PLUGIN_WORKER_NOT_RUNNING".into()));
    assert_eq!(
        card_status(&state.cards, &down, &card_id).await,
        CardState::Expired
    );
    assert!(state.cards.get(&card_id).is_some());

    // 插件明确答复不可继续（含形状不对）：删表项。
    let gone = Stub::new(Ok(json!({ "ok": true, "state": "expired" })));
    assert_eq!(
        card_status(&state.cards, &gone, &card_id).await,
        CardState::Expired
    );
    assert!(state.cards.get(&card_id).is_none());
}

#[tokio::test]
async fn resume_checks_thread_and_busy_before_calling_worker() {
    let state = PluginControlState::default();
    let (_, card_id) = pause(&state, THREAD, TOKEN);
    let stub = Stub::new(Ok(json!({ "ok": true })));
    assert_eq!(
        resume_card(&state.cards, &stub, OTHER_THREAD, &card_id, false).await,
        Err(PLUGIN_CONTROL_CARD_THREAD_MISMATCH)
    );
    assert_eq!(
        resume_card(&state.cards, &stub, THREAD, &card_id, true).await,
        Err(PLUGIN_CONTROL_THREAD_BUSY)
    );
    assert_eq!(
        resume_card(&state.cards, &stub, THREAD, "nope", false).await,
        Err(PLUGIN_CONTROL_RESUME_EXPIRED)
    );
    assert_eq!(stub.calls(), 0);
    assert!(state.cards.get(&card_id).is_some());
}

#[tokio::test]
async fn resume_is_one_shot_and_falls_back_to_card_fields() {
    let state = PluginControlState::default();
    let (_, card_id) = pause(&state, THREAD, TOKEN);
    let stub = Stub::new(Ok(json!({ "ok": true, "action": "NOT A METHOD" })));
    assert_eq!(
        resume_card(&state.cards, &stub, THREAD, &card_id, false).await,
        Ok(resume_content(Some(3), Some("pc.click")))
    );
    assert_eq!(*stub.methods.lock().unwrap(), [METHOD_RESUME]);
    assert_eq!(
        resume_card(&state.cards, &stub, THREAD, &card_id, false).await,
        Err(PLUGIN_CONTROL_RESUME_EXPIRED)
    );
    assert_eq!(stub.calls(), 1);
}

#[tokio::test]
async fn resume_consumes_on_explicit_refusal_and_restores_on_transport_error() {
    let state = PluginControlState::default();
    let (_, card_id) = pause(&state, THREAD, TOKEN);
    let down = Stub::new(Err("PLUGIN_WORKER_TIMEOUT".into()));
    assert_eq!(
        resume_card(&state.cards, &down, THREAD, &card_id, false).await,
        Err(PLUGIN_CONTROL_RESUME_EXPIRED)
    );
    assert!(state.cards.get(&card_id).is_some(), "传输失败要放回卡片");

    let refused = Stub::new(Ok(json!({ "ok": false, "code": "RESUME_EXPIRED" })));
    assert_eq!(
        resume_card(&state.cards, &refused, THREAD, &card_id, false).await,
        Err(PLUGIN_CONTROL_RESUME_EXPIRED)
    );
    assert!(state.cards.get(&card_id).is_none(), "明确拒绝后卡片已消耗");
}

#[tokio::test]
async fn cards_expire_after_ttl() {
    let state = PluginControlState::default();
    let (_, card_id) = pause(&state, THREAD, TOKEN);
    state
        .cards
        .age_for_test(&card_id, CARD_TTL + Duration::from_secs(1));
    let stub = Stub::new(Ok(json!({ "ok": true, "state": "paused" })));
    assert_eq!(
        card_status(&state.cards, &stub, &card_id).await,
        CardState::Expired
    );
    assert_eq!(stub.calls(), 0);
    assert_eq!(state.cards.len(), 0);
    let (_, fresh) = pause(&state, THREAD, TOKEN);
    assert_ne!(fresh, card_id, "过期后同一 token 建新卡");
}

#[test]
fn turn_registry_ignores_calls_outside_a_turn_and_is_taken_once() {
    let state = PluginControlState::default();
    let policy = WorkerExecutionPolicy::Sandbox;
    state.turns.record(&caller(None, Some(STREAM)), policy);
    state.turns.record(&caller(Some(THREAD), None), policy);
    assert_eq!(state.turns.tracked_turns(), 0);

    state
        .turns
        .record(&caller(Some(THREAD), Some(STREAM)), policy);
    state
        .turns
        .record(&caller(Some(THREAD), Some(STREAM)), policy);
    let workers = state.turns.take(THREAD, STREAM);
    assert_eq!(workers.len(), 1);
    assert_eq!(workers[0].worker_id, "main");
    assert!(state.turns.take(THREAD, STREAM).is_empty());
    assert_eq!(TurnEndReason::Cancelled.as_str(), "cancelled");
}

#[test]
fn clear_drops_cards_and_turns() {
    let state = PluginControlState::default();
    pause(&state, THREAD, TOKEN);
    state.turns.record(
        &caller(Some(THREAD), Some(STREAM)),
        WorkerExecutionPolicy::Sandbox,
    );
    state.clear();
    assert_eq!(state.cards.len(), 0);
    assert_eq!(state.turns.tracked_turns(), 0);
}

mod turn_end {
    use super::*;
    use crate::plugin_worker::broker::tests::test_broker;
    use crate::plugin_worker::codes::PLUGIN_WORKER_NOT_RUNNING;
    use crate::plugin_worker::control::notify::{declares_host_only, send_turn_end};
    use crate::plugin_worker::control::turns::TurnWorker;
    use crate::plugin_worker::control::METHOD_TURN_END;
    use crate::storage::db::user_schema::open_user_db;

    fn manifest(host_only: &[&str]) -> String {
        json!({
            "schema_version": 3,
            "workers": [{
                "id": "main",
                "entrypoint": "payload/workers/main.js",
                "isolation": "sandboxed_plugin",
                "resource_limits": { "memory_mb": 128, "cpu_percent": 10 },
                "host_only_methods": host_only
            }]
        })
        .to_string()
    }

    fn install(root: &std::path::Path, plugin_id: &str, manifest: &str) {
        open_user_db(root)
            .unwrap()
            .execute(
                "INSERT INTO plugin_registry (
                    plugin_id, version, source, status, manifest_json, package_hash,
                    signature, permissions_json, installed_at, updated_at
                 ) VALUES (?1,'1.0.0','test','enabled',?2,'hash','sig','[]',1,1)",
                rusqlite::params![plugin_id, manifest],
            )
            .unwrap();
    }

    fn worker(plugin_id: &str) -> TurnWorker {
        TurnWorker {
            plugin_id: plugin_id.into(),
            plugin_version: "1.0.0".into(),
            worker_id: "main".into(),
            policy: WorkerExecutionPolicy::Sandbox,
        }
    }

    /// (method, error_code)：审计按 audit_id upsert，一次调用一行。
    fn audited(root: &std::path::Path, plugin_id: &str) -> Vec<(String, Option<String>)> {
        let conn = open_user_db(root).unwrap();
        let mut statement = conn
            .prepare("SELECT method, error_code FROM plugin_worker_audit WHERE plugin_id=?1")
            .unwrap();
        let rows = statement
            .query_map([plugin_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        rows
    }

    #[tokio::test]
    async fn turn_end_only_goes_to_plugins_that_declare_it() {
        let root = tempfile::tempdir().unwrap();
        let broker = test_broker(root.path());
        install(
            root.path(),
            "com.example.declared",
            &manifest(&[METHOD_TURN_END]),
        );
        install(root.path(), "com.example.silent", &manifest(&[]));
        assert!(declares_host_only(
            &broker,
            &worker("com.example.declared"),
            METHOD_TURN_END
        ));
        assert!(!declares_host_only(
            &broker,
            &worker("com.example.silent"),
            METHOD_TURN_END
        ));
        assert!(!declares_host_only(
            &broker,
            &worker("com.example.missing"),
            METHOD_TURN_END
        ));

        send_turn_end(
            &broker,
            THREAD,
            STREAM,
            TurnEndReason::Completed,
            vec![worker("com.example.declared"), worker("com.example.silent")],
        )
        .await;

        // 声明了的插件走了 broker：Worker 未运行，返回 NOT_RUNNING，不拉起进程；
        // 没声明的根本不调。
        assert_eq!(
            audited(root.path(), "com.example.declared"),
            [(
                METHOD_TURN_END.to_owned(),
                Some(PLUGIN_WORKER_NOT_RUNNING.to_owned())
            )]
        );
        assert!(audited(root.path(), "com.example.silent").is_empty());
        assert!(
            !broker
                .has_plugin_process_for_test("com.example.declared", "1.0.0", "main")
                .await
        );
    }
}
