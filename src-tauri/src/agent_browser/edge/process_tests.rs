use super::*;

#[cfg(target_os = "linux")]
impl EdgeProcess {
    /// 测试里把一个现成的进程当浏览器进程接管，不走启动和握手。它必须是自立进程组起的。
    pub(in super::super) fn adopt_for_test(child: std::process::Child) -> Self {
        Self {
            mode: EdgeMode::Visible,
            profile_dir: PathBuf::new(),
            pid: child.id(),
            child: EdgeChild::new(child),
            _job: None,
        }
    }
}

#[test]
fn the_fallback_profile_dir_is_a_sibling_and_starts_out_empty() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("thread-42");
    let fallback = fallback_profile_dir(&profile);
    assert_eq!(fallback.parent(), profile.parent());
    assert_ne!(fallback, profile);

    // 上一轮重试的残留必须清掉，否则「换个干净目录」就名不副实。
    std::fs::create_dir_all(&fallback).unwrap();
    std::fs::write(fallback.join("Last Version"), "999.0.0.0").unwrap();
    assert!(!fallback_profile_dir(&profile).exists());
}

#[test]
fn known_chromium_exit_codes_are_explained() {
    use super::super::codes::explain;
    // 0 = 正常退出（移交给同 profile 实例、更新挂起后重启成新版、降权重启都会归一成它）；
    // 21 = PROCESS_NOTIFIED，较旧的 Edge 不归一时原样报这个码。
    assert!(explain(0).is_some());
    assert!(explain(21).is_some());
    assert!(explain(-1073741819).is_none());
}
