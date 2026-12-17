//! 进程树 helper 单测：回落路径跨平台跑，Job 语义只在 Windows 实跑。

use super::*;

#[test]
fn env_switch_disables_tree_kill() {
    assert!(tree_kill_enabled_with(None));
    assert!(tree_kill_enabled_with(Some("0")));
    assert!(!tree_kill_enabled_with(Some(TREE_KILL_DISABLE_ON)));
}

/// 收编失败（PID 不存在 / 没有 PID）回落为空树：不 panic、不报错，terminate 是空操作。
#[test]
fn attach_failure_falls_back_without_error() {
    // Windows 的 PID 都是 4 的倍数，这个值不会对应任何进程；Unix 上超出 pid_t 范围。
    const NO_SUCH_PID: u32 = u32::MAX;
    let tree = ProcessTree::adopt_pid(Some(NO_SUCH_PID), "test");
    assert!(!tree.is_tracking());
    assert!(!tree.terminate());
    let none = ProcessTree::adopt_pid(None, "test");
    assert!(!none.is_tracking());
    // 未解除的守卫 drop 时对空树结束也只是空操作。
    drop(TerminateOnDrop::new(none));
}

#[cfg(windows)]
mod windows_job_semantics {
    use super::*;
    use crate::process::tree_test_support::{ProbeExe, PROBE_PING_COUNT};

    const PING_TARGET: &str = "127.0.0.1";

    fn spawn_probe(probe: &ProbeExe) -> tokio::process::Child {
        let mut cmd = tokio::process::Command::new(&probe.path);
        cmd.args(["-n", PROBE_PING_COUNT, PING_TARGET])
            .stdout(std::process::Stdio::null())
            .kill_on_drop(true);
        crate::process::no_window::apply_tokio(&mut cmd);
        cmd.spawn().expect("spawn")
    }

    /// 显式变体：关句柄不杀进程（区别于宿主 Job 的 KILL_ON_JOB_CLOSE）。
    #[tokio::test]
    async fn dropping_tree_keeps_process_running() {
        let probe = ProbeExe::new("tree-drop");
        let _child = spawn_probe(&probe);
        let process = probe.wait_spawned().await;
        let tree = ProcessTree::adopt_pid(Some(process.pid), "test");
        assert!(tree.is_tracking());
        drop(tree);
        process.assert_alive();
    }

    #[tokio::test]
    async fn terminate_ends_adopted_process() {
        let probe = ProbeExe::new("tree-kill");
        let child = spawn_probe(&probe);
        let tree = ProcessTree::adopt_tokio(&child, "test");
        let process = probe.wait_spawned().await;
        assert!(tree.terminate());
        process.assert_gone();
    }
}
