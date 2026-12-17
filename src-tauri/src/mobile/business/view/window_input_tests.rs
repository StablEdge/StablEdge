use serde_json::{json, Value};

use super::super::super::{BridgeInput, ThreadInput, ThreadMeta};
use super::super::WindowProjection;

fn thread(id: &str, segments: &[&str]) -> ThreadInput {
    let meta = ThreadMeta {
        id: id.to_owned(),
        ..ThreadMeta::default()
    };
    ThreadInput {
        meta,
        segments: segments.iter().map(|seg| json!({ "id": seg })).collect(),
        ..ThreadInput::default()
    }
}

fn input(threads: Vec<ThreadInput>, unchanged: &[&str]) -> BridgeInput {
    BridgeInput {
        threads,
        segments_unchanged: unchanged.iter().map(|id| (*id).to_owned()).collect(),
        ..BridgeInput::default()
    }
}

fn apply(window: &mut WindowProjection, next: BridgeInput) {
    window.apply(next, Vec::new(), Vec::new(), 0);
}

fn segment_ids(window: &WindowProjection, id: &str) -> Vec<String> {
    let found = window.input.threads.iter().find(|t| t.meta.id == id);
    let segments = found.map(|t| t.segments.as_slice()).unwrap_or_default();
    segments.iter().filter_map(segment_id).collect()
}

fn segment_id(segment: &Value) -> Option<String> {
    let id = segment.get("id").and_then(Value::as_str);
    id.map(str::to_owned)
}

fn thread_ids(window: &WindowProjection) -> Vec<String> {
    let threads = window.input.threads.iter();
    threads.map(|t| t.meta.id.clone()).collect()
}

#[test]
fn unchanged_threads_keep_the_previous_segments() {
    let mut window = WindowProjection::default();
    let first = vec![thread("a", &["a1", "a2"]), thread("b", &["b1"])];
    apply(&mut window, input(first, &[]));
    let second = vec![thread("a", &[]), thread("b", &["b1", "b2"])];
    apply(&mut window, input(second, &["a"]));
    assert_eq!(segment_ids(&window, "a"), ["a1", "a2"]);
    assert_eq!(segment_ids(&window, "b"), ["b1", "b2"]);
    assert!(window.input.segments_unchanged.is_empty());
    assert!(!window.take_incomplete());
    // 再来一份仍没变：继续沿用（上一份里的段落是挪过来的，不能丢）。
    apply(&mut window, input(vec![thread("a", &[])], &["a"]));
    assert_eq!(segment_ids(&window, "a"), ["a1", "a2"]);
}

#[test]
fn threads_missing_from_the_new_input_are_removed() {
    let mut window = WindowProjection::default();
    let first = vec![thread("a", &["a1"]), thread("b", &["b1"])];
    apply(&mut window, input(first, &[]));
    // 列为没变但新输入里已经没有这条：照常移除。
    apply(&mut window, input(vec![thread("a", &[])], &["a", "b"]));
    assert_eq!(thread_ids(&window), ["a"]);
    assert_eq!(segment_ids(&window, "a"), ["a1"]);
}

#[test]
fn other_fields_follow_the_new_input() {
    let mut window = WindowProjection::default();
    apply(&mut window, input(vec![thread("a", &["a1"])], &[]));
    let mut streaming = thread("a", &[]);
    streaming.streaming = true;
    streaming.meta.title = "renamed".to_owned();
    apply(&mut window, input(vec![streaming], &["a"]));
    let kept = &window.input.threads[0];
    assert!(kept.streaming);
    assert_eq!(kept.meta.title, "renamed");
    assert_eq!(segment_ids(&window, "a"), ["a1"]);
}

#[test]
fn an_unknown_unchanged_thread_rejects_the_whole_input() {
    let mut window = WindowProjection::default();
    apply(&mut window, input(vec![thread("a", &["a1"])], &[]));
    let next = vec![thread("a", &["a1", "a2"]), thread("new", &[])];
    apply(&mut window, input(next, &["new"]));
    assert_eq!(thread_ids(&window), ["a"]);
    assert_eq!(segment_ids(&window, "a"), ["a1"]);
    assert!(window.take_incomplete());
    assert!(!window.take_incomplete(), "reported once");
    // 窗口整份重送后照常收下。
    let full = vec![thread("a", &["a1", "a2"]), thread("new", &["n1"])];
    apply(&mut window, input(full, &[]));
    assert_eq!(segment_ids(&window, "new"), ["n1"]);
    assert!(!window.take_incomplete());
}

#[test]
fn nothing_is_carried_over_a_release() {
    let mut window = WindowProjection::default();
    apply(&mut window, input(vec![thread("a", &["a1"])], &[]));
    window.release();
    apply(&mut window, input(vec![thread("a", &[])], &["a"]));
    assert!(window.take_incomplete());
    assert!(window.input.threads.is_empty());
}

#[test]
fn inputs_without_the_list_are_taken_whole() {
    let raw = json!({ "threads": [{ "meta": { "id": "a" }, "segments": [{ "id": "a1" }] }] });
    let parsed: BridgeInput = serde_json::from_value(raw).unwrap_or_default();
    assert!(parsed.segments_unchanged.is_empty());
    let mut window = WindowProjection::default();
    apply(&mut window, parsed);
    assert_eq!(segment_ids(&window, "a"), ["a1"]);
    assert!(!window.take_incomplete());
}
