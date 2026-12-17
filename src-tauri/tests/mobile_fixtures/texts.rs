//! 宿主侧文案与取数口（纯 Rust）：语言包完整性、状态行翻译、工具标题 / 失败判定 / 范围路径，
//! 以及 `segment_hints` 与投影现算的结果一致。期望文字从语言包取，不在这里另写文案表。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use crate::view::provider::segment_hints;
use crate::view::status_text::phone_status_text;
use crate::view::tool_kinds::is_failed_tool_output;
use crate::view::tool_label::{TOOL_LABEL_IDS, TOOL_LABEL_KEY_PREFIX};
use crate::view::tool_title::{display_scope_path, tool_hint, tool_title};
use crate::view::{self, BridgeInput, BridgeState, Texts, ThreadInput, ThreadMeta};

/// 前端语言包目录（相对 src-tauri）。
const LOCALES_DIR: &str = "../src/i18n/locales";
const SUPPORTED_LOCALE_COUNT: usize = 15;
const DEFAULT_LOCALE: &str = "zh-CN";
const EN_US: &str = "en-US";
const UNKNOWN_TAG: &str = "xx-YY";
/// 投影用到的 chat 键：全部 `status.*`（sidecar 可能发的状态引用）外加这几个。
const STATUS_KEY_PREFIX: &str = "status.";
const CHAT_TOOL_KEYS: &[&str] = &[
    "tool.genericAction",
    "tool.unknownFile",
    "tool.search.filesOnly",
];
const THINKING_KEY: &str = "status.thinking";
const RETRY_KEY: &str = "status.llmRetry";
const JOINER: &str = " · ";

pub fn bundle(locale: &str, namespace: &str) -> Map<String, Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(LOCALES_DIR)
        .join(locale)
        .join(format!("{namespace}.json"));
    let raw = fs::read_to_string(&path).unwrap_or_else(|err| panic!("{}: {err}", path.display()));
    let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|err| panic!("{locale}: {err}"));
    parsed.as_object().cloned().unwrap_or_default()
}

pub fn non_empty(table: &Map<String, Value>, key: &str) -> bool {
    table
        .get(key)
        .and_then(Value::as_str)
        .is_some_and(|text| !text.is_empty())
}

pub fn locales() -> Vec<String> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(LOCALES_DIR);
    let entries = fs::read_dir(&dir).unwrap_or_else(|err| panic!("{}: {err}", dir.display()));
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.path().is_dir())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// 宿主与前端的回落链只在缺键 / 空值时分岔：这里守住每种语言自己就有这些键。
#[test]
fn locale_bundles_have_every_projection_key() {
    let locales = locales();
    assert_eq!(locales.len(), SUPPORTED_LOCALE_COUNT, "{locales:?}");
    let reference = bundle(DEFAULT_LOCALE, "chat");
    let status_keys = reference
        .keys()
        .filter(|key| key.starts_with(STATUS_KEY_PREFIX));
    let chat_keys: Vec<&str> = status_keys
        .map(String::as_str)
        .chain(CHAT_TOOL_KEYS.iter().copied())
        .collect();
    let mut missing: Vec<String> = Vec::new();
    for locale in &locales {
        assert_eq!(Texts::for_locale(locale).locale(), locale.as_str());
        let chat = bundle(locale, "chat");
        let common = bundle(locale, "common");
        let chat_missing = chat_keys.iter().filter(|key| !non_empty(&chat, key));
        missing.extend(chat_missing.map(|key| format!("{locale} chat:{key}")));
        let labels = TOOL_LABEL_IDS
            .iter()
            .map(|id| format!("{TOOL_LABEL_KEY_PREFIX}{id}"));
        let label_missing = labels.filter(|key| !non_empty(&common, key));
        missing.extend(label_missing.map(|key| format!("{locale} common:{key}")));
    }
    assert!(missing.is_empty(), "missing or empty: {missing:?}");
}

#[test]
fn texts_pick_locale_and_fall_back() {
    assert_eq!(Texts::default().locale(), DEFAULT_LOCALE);
    assert_eq!(Texts::for_locale(UNKNOWN_TAG).locale(), DEFAULT_LOCALE);
    let en = Texts::for_locale(EN_US);
    assert_eq!(en.locale(), EN_US);
    let chat = bundle(EN_US, "chat");
    assert_eq!(
        en.chat(THINKING_KEY, &[]).as_deref(),
        chat[THINKING_KEY].as_str()
    );
    assert_eq!(en.chat("status.noSuchKey", &[]), None);
    let common = bundle(EN_US, "common");
    let key = format!("{TOOL_LABEL_KEY_PREFIX}terminal.execute");
    assert_eq!(en.common(&key).as_deref(), common[&key].as_str());
    assert_eq!(en.common("toolName.no_such_tool"), None);
}

#[test]
fn status_text_translates_references() {
    let zh = Texts::default();
    let thinking = zh.chat(THINKING_KEY, &[]).expect("status.thinking");
    let params = [("attempt", "2"), ("maxAttempts", "5")];
    let retry = zh.chat(RETRY_KEY, &params).expect("status.llmRetry");
    assert_eq!(phone_status_text(None, zh), "");
    assert_eq!(phone_status_text(Some(""), zh), "");
    assert_eq!(
        phone_status_text(Some("@i18n:status.llmRetry:2:5"), zh),
        retry
    );
    let hex = [("attempt", "16"), ("maxAttempts", "10")];
    let hex = zh.chat(RETRY_KEY, &hex).expect("status.llmRetry");
    assert_eq!(
        phone_status_text(Some("@i18n:status.llmRetry:0x10:1e1"), zh),
        hex
    );
    assert_eq!(phone_status_text(Some("@i18n:status.nope"), zh), thinking);
    assert_eq!(phone_status_text(Some("@i18n:"), zh), thinking);
    assert_eq!(phone_status_text(Some("Linking"), zh), "Linking");
}

#[test]
fn scope_paths_follow_search_summary() {
    let root = Some(r"d:/work/repo");
    assert_eq!(display_scope_path(r"D:\work\repo\src\lib", root), "src/lib");
    assert_eq!(display_scope_path(r"D:\work\repo\", root), "");
    assert_eq!(
        display_scope_path(r"D:\work\repository\a", root),
        "repository/a"
    );
    assert_eq!(display_scope_path("/a/b/c/d", None), "c/d");
    assert_eq!(display_scope_path(r"\\server\share\dir\f", None), "dir/f");
    assert_eq!(display_scope_path(r"src\a\", None), "src/a");
    assert_eq!(display_scope_path(" . ", None), "");
}

#[test]
fn failed_output_matches_tool_output_display() {
    let failed = [
        "Error: boom",
        "  [error] bad",
        r#"{"error":"boom"}"#,
        r#"{"error":{"code":1}}"#,
        r#" {"ok":false} "#,
        "Memory entry not found.  ",
        "ISSUE_TERMINAL_DENIED: no",
    ];
    let fine = [
        "",
        "ok",
        r#"{"error":"  "}"#,
        r#"{"ok":true}"#,
        "[1,2]",
        "ISSUE_TERMINAL_DENIED no",
        "see Error: later",
    ];
    for text in failed {
        assert!(is_failed_tool_output(text), "{text:?} should fail");
    }
    for text in fine {
        assert!(!is_failed_tool_output(text), "{text:?} should pass");
    }
}

#[test]
fn tool_titles_and_hints() {
    let zh = Texts::default();
    let input = r#"{"action":"screenshot","url":"https://example.com"}"#;
    let hint = tool_hint("browser", input, None, zh, None);
    let label = zh
        .common(&format!("{TOOL_LABEL_KEY_PREFIX}browser.screenshot"))
        .expect("browser.screenshot label");
    assert_eq!(hint.title, format!("{label}{JOINER}https://example.com"));
    assert!(!hint.explore);
    assert!(hint.deliverable);
    assert_eq!(tool_title("browser", input, None, zh, None), hint.title);
    let build = r#"{"action_name":"Build","command":"cargo  build\n"}"#;
    assert_eq!(
        tool_title("terminal", build, None, zh, None),
        "Build · cargo build"
    );
    let same = r#"{"action_name":"ls","command":"ls"}"#;
    assert_eq!(tool_title("terminal", same, None, zh, None), "ls");
    let search = r#"{"action":"search","query":"x","path":"D:\\r\\src"}"#;
    let found = tool_hint("text_file", search, None, zh, Some(r"D:\r"));
    assert!(found.explore);
    assert!(!found.deliverable);
    assert!(
        found.title.ends_with(&format!("{JOINER}x{JOINER}src")),
        "{}",
        found.title
    );
}

fn call(id: &str, seq: i64, call_id: &str, content: &str) -> Value {
    json!({
        "id": id, "turnId": "r2", "seqNo": seq, "createdAt": seq, "role": "assistant",
        "segType": "tool_call", "toolName": "terminal", "toolCallId": call_id, "content": content
    })
}

fn result(id: &str, seq: i64, call_id: &str, content: &str) -> Value {
    json!({
        "id": id, "turnId": "r2", "seqNo": seq, "createdAt": seq, "role": "assistant",
        "segType": "tool_result", "toolName": "terminal", "toolCallId": call_id, "content": content
    })
}

fn hint_thread() -> ThreadInput {
    let user = json!({
        "id": "u1", "turnId": "r1", "seqNo": 1, "createdAt": 1, "role": "user",
        "segType": "user", "content": "run"
    });
    ThreadInput {
        meta: ThreadMeta {
            id: "t1".into(),
            title: "Hints".into(),
            updated_at: 10,
            ..ThreadMeta::default()
        },
        segments: vec![
            user,
            call("s-c1", 2, "c1", r#"{"action":"execute","command":"make"}"#),
            result("s-r1", 3, "c1", "Error: boom"),
            call("s-c2a", 4, "c2", ""),
            call("s-c2b", 5, "c2", r#"{"action":"execute","command":"ls"}"#),
            result("s-r2", 6, "c2", "a.txt"),
        ],
        ..ThreadInput::default()
    }
}

/// `segment_hints` 给的提示与投影自己现算的一致：带不带提示，消息帧相同。
#[test]
fn segment_hints_match_projection() {
    let en = Texts::for_locale(EN_US);
    let thread = hint_thread();
    let hints = segment_hints(&thread, en, None);
    let failed: Vec<&str> = hints
        .iter()
        .filter(|(_, hint)| hint.failed)
        .map(|(id, _)| id.as_str())
        .collect();
    assert_eq!(failed, ["s-r1"]);
    assert!(hints.contains_key("s-c2b") && !hints.contains_key("s-c2a"));
    let label = en
        .common("toolName.terminal.execute")
        .expect("terminal label");
    let first = hints["s-c1"].tool.as_ref().expect("tool hint for c1");
    assert_eq!(first.title, format!("{label}{JOINER}make"));
    let input = |hints: HashMap<String, _>| BridgeInput {
        locale: Some(EN_US.into()),
        threads: vec![ThreadInput {
            hints,
            ..hint_thread()
        }],
        ..BridgeInput::default()
    };
    let frame = |input: &BridgeInput| {
        let mut state = BridgeState::default();
        let found = view::conversation_messages(&mut state, input, "t1");
        found.map(|frame| frame.body).unwrap_or(Value::Null)
    };
    let bare = frame(&input(HashMap::new()));
    assert_eq!(bare, frame(&input(hints)));
    let messages = &bare["messages"];
    assert_eq!(messages[1]["status"], "failed");
    assert_eq!(messages[2]["title"], format!("{label}{JOINER}ls"));
}
