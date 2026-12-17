//! 终端盯梢的单测：关键词判定（整词、跨段拼行、提示符行、忽略词）、摘录截取、规则校验与
//! 触发事件的线上字段名。

use super::*;

fn detector(keywords: &[&str]) -> KeywordDetector {
    KeywordDetector::new(
        &keywords.iter().map(|k| k.to_string()).collect::<Vec<_>>(),
        &[],
    )
}

#[test]
fn keywords_match_whole_words_case_insensitively() {
    let mut d = detector(&["error", "Traceback"]);
    assert_eq!(
        d.feed("2026-10-17 ERROR pool: connection refused\n"),
        Some((
            "error".into(),
            "2026-10-17 ERROR pool: connection refused".into()
        ))
    );
    assert_eq!(d.feed("no_errors_here errorless\n"), None);
    assert_eq!(
        d.feed("traceback (most recent call last):\n").map(|h| h.0),
        Some("Traceback".into())
    );
}

#[test]
fn chinese_keywords_match_inside_chinese_text() {
    let mut d = detector(&["错误"]);
    assert!(d.feed("连接数据库发生错误，重试中\n").is_some());
}

#[test]
fn lines_split_across_chunks_are_joined_before_matching() {
    let mut d = detector(&["failed"]);
    assert_eq!(d.feed("build fa"), None);
    assert_eq!(
        d.feed("iled with 3 errors\nok\n").map(|h| h.1),
        Some("build failed with 3 errors".into())
    );
}

#[test]
fn prompt_lines_with_the_typed_command_do_not_count() {
    let mut d = detector(&["error"]);
    assert_eq!(d.feed("PS D:\\ops> cat error.log\n"), None);
    assert_eq!(d.feed("deploy@prod-web-01:~$ grep error app.log\n"), None);
    assert_eq!(d.feed("C:\\Users\\me>type error.txt\n"), None);
    assert!(d.feed("  error: disk full\n").is_some());
}

#[test]
fn no_keywords_never_match() {
    let mut d = detector(&[]);
    assert_eq!(d.feed("error everywhere\n"), None);
}

#[test]
fn excerpt_keeps_the_last_lines_and_trims_long_ones() {
    let output = format!("a\nb\nc\n{}\n\n", "x".repeat(EXCERPT_LINE_MAX_CHARS + 5));
    let text = excerpt(&output, 2);
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0], "c");
    assert!(lines[1].ends_with('…'));
    assert_eq!(excerpt("", 10), "");
}

#[test]
fn ignore_words_suppress_a_matching_line() {
    let mut d = KeywordDetector::new(&["error".into()], &["/api/health".into()]);
    assert_eq!(d.feed("GET /api/health 500 error\n"), None);
    assert!(d.feed("GET /api/orders 500 error\n").is_some());
}

#[test]
fn rules_reject_blank_or_too_many_keywords() {
    let rules = |keywords: Vec<String>| TerminalTriggerRules {
        keywords,
        exit_code: true,
        ignore: Vec::new(),
    };
    assert!(rules(vec!["error".into()]).validate().is_ok());
    assert!(rules(vec!["  ".into()]).validate().is_err());
    let many = (0..=crate::focus::log_scan::MAX_KEYWORDS)
        .map(|i| format!("k{i}"))
        .collect();
    assert!(rules(many).validate().is_err());
    let rules: TerminalTriggerRules =
        serde_json::from_value(serde_json::json!({ "keywords": ["error"] })).unwrap();
    assert!(rules.ignore.is_empty());
}

#[test]
fn trigger_payload_uses_wire_names() {
    let payload = FocusTerminalTriggerPayload {
        watch_id: "w".into(),
        shell_id: "term-1".into(),
        reason: FocusTerminalTriggerReason::ExitCode,
        keyword: None,
        exit_code: Some(1),
        code_source: Some(CodeSource::Collapsed),
        line: String::new(),
    };
    let json = serde_json::to_value(payload).unwrap();
    assert_eq!(json["reason"], "exit_code");
    assert_eq!(json["shell_id"], "term-1");
    assert_eq!(json["code_source"], "collapsed");
}
