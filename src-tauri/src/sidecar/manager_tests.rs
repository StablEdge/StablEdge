//! `manager.rs` 的单测：共享 PID holder 只由 spawn 成功 / stop / Drop 改写，握手错误码与重试规则，代际号。

use super::*;

#[test]
fn new_does_not_touch_shared_pid_holder() {
    // `new` 不应改写 holder——PID 生命周期只由 spawn 成功 / stop / Drop 驱动。
    let generation = Arc::new(RwLock::new(None));
    let pid = Arc::new(AtomicU32::new(7777));
    let _mgr = SidecarManager::new(generation, pid.clone());
    assert_eq!(pid.load(Ordering::Relaxed), 7777);
}

#[test]
fn drop_clears_shared_pid_holder() {
    // 模拟 spawn 已写入 PID，manager 析构后 holder 必须回零，网关据此
    // 不会再把已退出的 Sidecar PID 当成保护目标。
    let generation = Arc::new(RwLock::new(None));
    let pid = Arc::new(AtomicU32::new(0));
    {
        let _mgr = SidecarManager::new(generation, pid.clone());
        pid.store(4242, Ordering::Relaxed);
    }
    assert_eq!(pid.load(Ordering::Relaxed), 0);
}

#[test]
fn handshake_errors_keep_protocol_codes_and_retry_rules() {
    let stderr: StderrBuffer = Arc::new(Mutex::new(VecDeque::new()));
    let cases = [
        (codes::HELLO_TIMEOUT, codes::HELLO_TIMEOUT, true),
        (codes::READY_TIMEOUT, codes::READY_TIMEOUT, true),
        (codes::PROTOCOL_MISMATCH, codes::PROTOCOL_MISMATCH, false),
        (
            crate::ipc::sidecar_pipe_codes::PEER_GONE,
            codes::STARTUP_PIPE_CLOSED,
            true,
        ),
    ];
    for (pipe_code, expected, retry) in cases {
        let err = handshake_error(PipeErr::new(pipe_code, "x"), &stderr);
        assert_eq!(err.code, expected);
        assert_eq!(err.should_retry_start(), retry, "{pipe_code}");
    }
}

#[test]
fn generations_are_unique_and_nonzero() {
    let a = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    let b = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    assert!(a > 0 && b > a);
}
