use super::*;

/// 每个测试用自己的对话 id：占位表是进程级的，测试并行跑也不互相影响。
fn thread(name: &str) -> String {
    format!("thread-slot-test-{name}")
}

#[test]
fn second_hold_on_the_same_thread_is_refused_until_the_first_drops() {
    let id = thread("same");
    let first = try_hold(&id).expect("first hold succeeds");
    assert!(
        try_hold(&id).is_none(),
        "a busy thread cannot be held twice"
    );
    drop(first);
    assert!(
        try_hold(&id).is_some(),
        "released after the first slot drops"
    );
}

#[test]
fn different_threads_do_not_block_each_other() {
    let (a, b) = (thread("a"), thread("b"));
    let _held_a = try_hold(&a).expect("thread a");
    let held_b = try_hold(&b);
    assert!(held_b.is_some(), "another thread is free");
}

#[test]
fn busy_error_carries_the_turn_busy_code_and_key() {
    let error = busy_error();
    let line = crate::tui_bridge::protocol::reply_line(1, &Err(error));
    let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(parsed["error"]["code"], codes::TURN_BUSY);
    assert_eq!(parsed["error"]["message_key"], keys::TURN_BUSY);
}
