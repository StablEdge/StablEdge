use super::*;
use serde_json::json;

#[test]
fn plain_user_message_is_user() {
    let origin = classify(&json!({"content": "hello"}));
    assert_eq!(origin.source, SOURCE_USER);
    assert_eq!(origin.system_origin, None);
}

#[test]
fn peer_message_reads_first_letter() {
    let origin = classify(&json!({
        "content": "部署完成",
        "metadata": {
            "systemOrigin": "peer_message",
            "peerMessages": [
                {"from_thread_id": "thread-a", "from_title": "UB 会话", "created_at_ms": 42},
                {"from_thread_id": "thread-b", "from_title": "其他"}
            ]
        }
    }));
    assert_eq!(origin.source, SOURCE_PEER);
    assert_eq!(origin.peer_from_thread_id.as_deref(), Some("thread-a"));
    assert_eq!(origin.peer_from_title.as_deref(), Some("UB 会话"));
    assert_eq!(origin.source_at, Some(42));
    assert_eq!(origin.system_origin.as_deref(), Some("peer_message"));
}

#[test]
fn peer_without_letters_still_peer() {
    let origin = classify(&json!({"metadata": {"systemOrigin": "peer_message"}}));
    assert_eq!(origin.source, SOURCE_PEER);
    assert_eq!(origin.peer_from_thread_id, None);
}

#[test]
fn subagent_wake_parses_first_entry() {
    let content = "【后台子代理结论送达】以下是结论：\n\n### researcher「查 worker\n标识」· 完成 · 用时 1:02\nworker_id: w-1\n\n结论正文\n\n### operator「改代码」· 完成 · 用时 0:10\nworker_id: w-2\n\nok";
    let origin = classify(&json!({
        "content": content,
        "metadata": {"systemOrigin": "subagent_results"}
    }));
    assert_eq!(origin.source, SOURCE_SUBAGENT);
    assert_eq!(origin.worker_name.as_deref(), Some("researcher"));
    assert_eq!(origin.worker_title.as_deref(), Some("查 worker 标识"));
    assert_eq!(origin.worker_id.as_deref(), Some("w-1"));
}

#[test]
fn legacy_wake_without_origin_detected_by_marker() {
    let content = "【子代理提问】你派到后台的子代理暂停了：\n\n### operator「改样式」提问\nworker_id: w-9\n\n要不要删？";
    let origin = classify(&json!({"content": content}));
    assert_eq!(origin.source, SOURCE_SUBAGENT);
    assert_eq!(origin.system_origin, None);
    assert_eq!(origin.worker_id.as_deref(), Some("w-9"));
    assert_eq!(origin.worker_name.as_deref(), Some("operator"));
}

#[test]
fn subagent_without_entries_has_no_worker() {
    let origin = classify(&json!({
        "content": "结论",
        "metadata": {"systemOrigin": "subagent_results"}
    }));
    assert_eq!(origin.source, SOURCE_SUBAGENT);
    assert_eq!(origin.worker_id, None);
    assert_eq!(origin.worker_name, None);
}

#[test]
fn worker_id_of_later_entry_is_not_borrowed() {
    let content = "【后台任务结果送达】x\n\n### terminal「npm test」· 完成 · 用时 0:01\n\nok\n\n### operator「b」· 完成 · 用时 0:01\nworker_id: w-2\n\nok";
    let origin = classify(&json!({"content": content}));
    assert_eq!(origin.worker_name.as_deref(), Some("terminal"));
    assert_eq!(origin.worker_id, None);
}

#[test]
fn summaries_classify_before_truncating_content() {
    let long_body = "x".repeat(1000);
    let content = format!(
        "【后台子代理结论送达】{long_body}\n\n### researcher「查」· 完成 · 用时 0:01\nworker_id: w-late\n\nok"
    );
    let raw = json!([
        {"id": "u-1", "seqNo": 1, "role": "user", "segType": "user", "content": content},
        {"id": "u-2", "seqNo": 2, "role": "user", "segType": "user", "content": "plain"}
    ])
    .to_string();
    let summaries = super::super::thread_paging::user_message_summaries(&raw).unwrap();
    assert_eq!(summaries[0].origin.source, SOURCE_SUBAGENT);
    assert_eq!(summaries[0].origin.worker_id.as_deref(), Some("w-late"));
    assert_eq!(summaries[1].origin.source, SOURCE_USER);
}

#[test]
fn other_system_origin_passes_through() {
    let origin = classify(&json!({
        "content": "答案",
        "metadata": {"systemOrigin": "question_answer"}
    }));
    assert_eq!(origin.source, "question_answer");
    assert_eq!(origin.system_origin.as_deref(), Some("question_answer"));
}

// ---- 英文定稿（5831152d9 起）与跨端契约 ----
//
// 英文样本与前端 `src/features/background-subagents/wakeTextTestFixtures.ts` 逐字相同，
// 按 `python/app/agent/nodes/background_inbox.py` 构造：头尾 31-51 行，状态词 `_STATUS_LABELS`
// 24-29 行，标题行 `_format_finished` 84-94 行 / `format_subagent_questions` 65-72 行。
// 中文样本是 5831152d9 之前的旧格式（旧对话落库数据）。

const EN_SUBAGENT_WAKE: &str = "[Background subagent results] Below are the conclusions of subagents you sent to the background (delivered by the system, not a new user message):\n\n### researcher \"Price check for A\" · done · took 2:40\nworker_id: w1\n\nBasic $9/mo\n\nTeam $15\n\n### operator \"Fix README\" · stopped by the user · took 0:12\nworker_id: w2\n\n(no conclusion produced)\n\nContinue with these conclusions: keep going on unfinished work; when everything is done, give the user one consolidated answer.";
const EN_TASK_WAKE: &str = "[Background task results] Below are the results of subagents / terminal waits you put in the background (delivered by the system, not a new user message):\n\n### terminal \"npm test\" · failed · took 0:05\nworker_id: call-1\n\nshell_id=sh-1 · 退出码 1\n\n### terminal \"等待构建\" · timed out · took 60:02\nworker_id: call-2\n\nshell_id=sh-2 · 命令还在运行\n\n### sleep \"看部署\" · done · took 20:00\nworker_id: call-3\n\n这是本对话的 Agent 在 10:00 挂的 sleep，预定 20 分钟，现已到点。\n原因：看部署\n现在继续做原计划的事。\n\n### builder \"first line\nsecond line\" · done · took 10:38\nworker_id: w4\n\ndone it\n\nContinue with these conclusions: keep going on unfinished work; when everything is done, give the user one consolidated answer.";
const EN_QUESTION_WAKE: &str = "[Subagent question] A subagent you sent to the background has paused and is waiting for your answer (delivered by the system, not a new user message):\n\n### operator \"Restyle panel\" asks\nworker_id: w9\n\n保留旧接口吗？\nA. 保留\nB. 替换\n\nAfter answering, continue your own work. When the user needs to decide, ask the user first, then reply the user's answer to it.";
const ZH_SUBAGENT_WAKE: &str = "【后台子代理结论送达】以下是你之前派到后台的子代理的结论（系统送达，不是用户的新消息）：\n\n### researcher「调研 A 的定价」· 完成 · 用时 2:40\nworker_id: w1\n\n基础版 $9/月\n\n### operator「改 README」· 已被用户中止 · 用时 0:12\nworker_id: w2\n\n（没有产出结论）\n\n请结合这些结论继续：还在做的事接着做；全部完成时给用户一个整合后的答复。";

/// 契约：(正文, 名称, 标题, worker_id)；宿主只取第一个条目，状态与用时由前端解析断言。
const WAKE_CONTRACT_CASES: [(&str, &str, &str, &str); 4] = [
    (EN_SUBAGENT_WAKE, "researcher", "Price check for A", "w1"),
    (EN_TASK_WAKE, "terminal", "npm test", "call-1"),
    (EN_QUESTION_WAKE, "operator", "Restyle panel", "w9"),
    (ZH_SUBAGENT_WAKE, "researcher", "调研 A 的定价", "w1"),
];

#[test]
fn wake_contract_samples_parse_first_entry_without_origin() {
    for (content, name, title, worker_id) in WAKE_CONTRACT_CASES {
        let origin = classify(&json!({ "content": content }));
        assert_eq!(origin.source, SOURCE_SUBAGENT, "{name}");
        assert_eq!(origin.system_origin, None);
        assert_eq!(origin.worker_name.as_deref(), Some(name));
        assert_eq!(origin.worker_title.as_deref(), Some(title));
        assert_eq!(origin.worker_id.as_deref(), Some(worker_id));
    }
}

#[test]
fn english_wake_with_origin_reads_first_entry() {
    let origin = classify(&json!({
        "content": EN_SUBAGENT_WAKE,
        "metadata": {"systemOrigin": "subagent_results"}
    }));
    assert_eq!(origin.source, SOURCE_SUBAGENT);
    assert_eq!(origin.system_origin.as_deref(), Some("subagent_results"));
    assert_eq!(origin.worker_name.as_deref(), Some("researcher"));
    assert_eq!(origin.worker_title.as_deref(), Some("Price check for A"));
}

#[test]
fn english_sleep_and_multiline_titles() {
    let sleep = "[Background task results] x\n\n### sleep \"看部署\" · done · took 20:00\nworker_id: call-3\n\n原因：看部署";
    let origin = classify(&json!({ "content": sleep }));
    assert_eq!(origin.worker_name.as_deref(), Some("sleep"));
    assert_eq!(origin.worker_title.as_deref(), Some("看部署"));
    assert_eq!(origin.worker_id.as_deref(), Some("call-3"));

    let multiline = "[Background subagent results] x\n\n### builder \"first line\nsecond line\" · done · took 10:38\nworker_id: w4\n\ndone it";
    let origin = classify(&json!({ "content": multiline }));
    assert_eq!(origin.worker_name.as_deref(), Some("builder"));
    assert_eq!(
        origin.worker_title.as_deref(),
        Some("first line second line")
    );
    assert_eq!(origin.worker_id.as_deref(), Some("w4"));
}

#[test]
fn english_statuses_and_question_titles() {
    for status in ["done", "failed", "stopped by the user", "timed out"] {
        let content = format!(
            "[Background task results] x\n\n### terminal \"npm test\" · {status} · took 0:01\nworker_id: c-1\n\nok"
        );
        let origin = classify(&json!({ "content": content }));
        assert_eq!(origin.worker_title.as_deref(), Some("npm test"), "{status}");
        assert_eq!(origin.worker_id.as_deref(), Some("c-1"), "{status}");
    }
    let quoted =
        "[Subagent question] x\n\n### operator \"改「样」式 \"v2\"\" asks\nworker_id: w-q\n\n?";
    let origin = classify(&json!({ "content": quoted }));
    assert_eq!(origin.worker_name.as_deref(), Some("operator"));
    assert_eq!(origin.worker_title.as_deref(), Some("改「样」式 \"v2\""));
    assert_eq!(origin.worker_id.as_deref(), Some("w-q"));
}

#[test]
fn english_worker_id_of_later_entry_is_not_borrowed() {
    let content = "[Background task results] x\n\n### terminal \"npm test\" · done · took 0:01\n\nok\n\n### operator \"b\" · done · took 0:01\nworker_id: w-2\n\nok";
    let origin = classify(&json!({ "content": content }));
    assert_eq!(origin.worker_name.as_deref(), Some("terminal"));
    assert_eq!(origin.worker_id, None);
}

#[test]
fn english_marker_text_without_brackets_is_user() {
    let origin = classify(&json!({"content": "Background subagent results look fine"}));
    assert_eq!(origin.source, SOURCE_USER);
}
