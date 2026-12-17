use super::*;
use serde_json::json;

#[test]
fn seq_follows_first_entry_and_skips_get_a_closed_step() {
    let mut trace = Trace::default();
    trace.start("a", "start");
    let mut out = Outputs::new();
    out.insert("trigger".into(), json!(true));
    trace.settle("a", "start", TaskRunStatus::Succeeded, None, Some(&out));
    trace.settle("b", "end", TaskRunStatus::Skipped, None, None);
    let steps = trace.steps();
    assert_eq!(steps[0].seq, Some(1));
    assert_eq!(steps[1].seq, Some(2));
    assert!(matches!(steps[1].status, TaskRunStatus::Skipped));
    assert_eq!(steps[1].duration_ms, Some(0));
    assert_eq!(
        steps[0].outputs_preview.as_deref(),
        Some("{\n  \"trigger\": true\n}")
    );
}

#[test]
fn finalize_closes_open_steps_with_the_reason() {
    let mut trace = Trace::default();
    trace.start("loop/0/x", "delay");
    trace.finalize(TaskRunStatus::Failed, Some("unfinished"));
    assert!(matches!(trace.steps()[0].status, TaskRunStatus::Failed));
    assert_eq!(trace.steps()[0].summary, "unfinished");
}

#[test]
fn logs_keep_the_latest_entries_and_clip_text() {
    let mut trace = Trace::default();
    for i in 0..(RUN_TRACE_MAX_LOGS + 5) {
        trace.log("n", "info", i.to_string());
    }
    assert_eq!(trace.logs.len(), RUN_TRACE_MAX_LOGS);
    assert_eq!(trace.logs.front().map(|e| e.message.as_str()), Some("5"));
    let json = trace.logs_json().expect("logs");
    assert!(json.chars().count() <= RUN_LOGS_MAX_CHARS);
    assert!(json.starts_with(r#"[{"timestamp":"#));
    assert_eq!(clip("abcdef".into(), 4), "abc…");
}
