use super::*;
use std::fs;

const PV: &str = "158.0.4370.33";
const OPV: &str = "157.0.4341.60";
/// 本机现场抄下来的 `cmd` 形态（路径无关紧要，只看开关）。
const RENAME_CMD: &str = r#""C:\Program Files (x86)\Microsoft\Edge\Application\158.0.4370.33\Installer\setup.exe" --msedge --channel=stable --system-level --verbose-logging --Rename-Msedge-Exe"#;
const DELETING_DIR: &str = "157.0.4341.60.deleting";

/// 一个 `Application` 目录：根下有旧壳 `msedge.exe`。
fn app_dir() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(EXE_NAME), b"").unwrap();
    dir
}

/// 建 `<app>\<version>\msedge.exe`，返回 exe 路径。
fn version_dir(app: &Path, version: &str) -> PathBuf {
    let dir = app.join(version);
    fs::create_dir_all(&dir).unwrap();
    let exe = dir.join(EXE_NAME);
    fs::write(&exe, b"").unwrap();
    exe
}

fn state(pv: Option<&str>, opv: Option<&str>, cmd: Option<&str>) -> UpdateClientState {
    UpdateClientState {
        pv: pv.map(str::to_string),
        opv: opv.map(str::to_string),
        cmd: cmd.map(str::to_string),
    }
}

/// 注入注册表值后的挂起判定（生产走 [`probe_install`] 读真实注册表）。
fn detect(app: &Path, state: &UpdateClientState) -> Option<PendingUpdate> {
    inspect_update(app, state).pending()
}

#[test]
fn a_settled_install_is_not_pending() {
    let app = app_dir();
    version_dir(app.path(), PV);
    assert_eq!(detect(app.path(), &state(Some(PV), None, None)), None);
    // 证据照样收集，诊断日志里能看到 pv。
    let evidence = inspect_update(app.path(), &state(Some(PV), None, None));
    assert!(!evidence.is_pending());
    assert_eq!(evidence.pv.as_deref(), Some(PV));
}

#[test]
fn new_msedge_exe_alone_means_pending() {
    let app = app_dir();
    fs::write(app.path().join(NEW_EXE_NAME), b"").unwrap();
    let pending = detect(app.path(), &UpdateClientState::default())
        .expect("new_msedge.exe next to msedge.exe is a pending rename");
    assert_eq!(pending.pv, None);
    assert_eq!(pending.versioned_exe, None, "no pv, no versioned exe");
}

#[test]
fn registry_opv_means_pending_and_points_at_the_pv_dir() {
    let app = app_dir();
    let versioned = version_dir(app.path(), PV);
    version_dir(app.path(), OPV);
    let pending = detect(app.path(), &state(Some(PV), Some(OPV), None))
        .expect("opv set means an update is waiting");
    assert_eq!(pending.pv.as_deref(), Some(PV));
    assert_eq!(pending.opv.as_deref(), Some(OPV));
    assert_eq!(pending.versioned_exe, Some(versioned));
}

#[test]
fn rename_switch_in_cmd_means_pending_case_insensitively() {
    let app = app_dir();
    let evidence = inspect_update(app.path(), &state(Some(PV), None, Some(RENAME_CMD)));
    assert!(evidence.cmd_has_rename);
    assert!(evidence.is_pending());
    let other_cmd = state(Some(PV), None, Some("setup.exe --system-level"));
    assert_eq!(detect(app.path(), &other_cmd), None);
}

#[test]
fn a_deleting_dir_alone_is_not_pending_but_is_recorded() {
    let app = app_dir();
    fs::write(app.path().join(DELETING_DIR), b"").unwrap();
    let evidence = inspect_update(app.path(), &UpdateClientState::default());
    assert!(!evidence.deleting_dir_present, "only directories count");

    let app = app_dir();
    fs::create_dir_all(app.path().join(DELETING_DIR)).unwrap();
    let evidence = inspect_update(app.path(), &state(Some(PV), None, None));
    assert!(evidence.deleting_dir_present, "kept for the diagnosis line");
    assert!(
        !evidence.is_pending(),
        ".deleting alone must keep the .retry path"
    );
    assert_eq!(evidence.pending(), None);

    // 和真正的挂起证据同时出现时，照样按挂起处理。
    let evidence = inspect_update(app.path(), &state(Some(PV), Some(OPV), None));
    assert!(evidence.deleting_dir_present);
    assert!(evidence.is_pending());
}

#[test]
fn the_versioned_exe_must_exist_and_pv_must_be_a_version() {
    let app = app_dir();
    let pending = detect(app.path(), &state(Some(PV), Some(OPV), None)).expect("pending");
    assert_eq!(pending.versioned_exe, None, "pv dir has no msedge.exe");

    // 注册表值拼进路径前必须是版本号，不能把 `..` 之类带进来。
    let app = app_dir();
    version_dir(app.path(), DELETING_DIR);
    let hostile = state(Some(DELETING_DIR), Some(OPV), None);
    let pending = detect(app.path(), &hostile).expect("pending");
    assert_eq!(pending.versioned_exe, None);
    let traversal = state(Some(r"..\..\Windows"), Some(OPV), None);
    let pending = detect(app.path(), &traversal).expect("pending");
    assert_eq!(pending.versioned_exe, None);
}

#[test]
fn blank_registry_values_count_as_missing() {
    let app = app_dir();
    assert_eq!(
        detect(app.path(), &state(Some("  "), Some(" "), Some(""))),
        None
    );
}

#[cfg(windows)]
#[test]
fn probe_install_reads_the_exe_dir_as_the_application_dir() {
    // new_msedge.exe 是文件系统证据，不依赖本机注册表现状，所以结果是确定的。
    let app = app_dir();
    fs::write(app.path().join(NEW_EXE_NAME), b"").unwrap();
    let evidence = probe_install(&app.path().join(EXE_NAME));
    assert!(evidence.new_exe_present);
    assert!(evidence.is_pending());

    assert_eq!(probe_install(Path::new("")), UpdateEvidence::default());
}

/// Linux 上没有 Edge 更新挂起：安装目录里摆着同样的证据也不算，启动失败只走换目录。
#[cfg(target_os = "linux")]
#[test]
fn probe_install_never_reports_a_pending_update_on_linux() {
    let app = app_dir();
    fs::write(app.path().join(NEW_EXE_NAME), b"").unwrap();
    let evidence = probe_install(&app.path().join(EXE_NAME));
    assert_eq!(evidence, UpdateEvidence::default());
    assert!(!evidence.is_pending());
}

#[test]
fn the_pending_message_is_tagged_and_tells_the_user_what_to_do() {
    let pending = PendingUpdate {
        pv: Some(PV.to_string()),
        opv: Some(OPV.to_string()),
        versioned_exe: None,
    };
    let message = pending.message(None);
    assert!(message.starts_with(&format!("[{}] ", codes::EDGE_UPDATE_PENDING)));
    assert!(message.contains(&format!("{OPV} → 新版 {PV}")));
    assert!(message.contains("如果重试仍然失败"));
    assert!(message.contains("重启电脑"));
    assert!(
        !message.contains("在此之前重试不会成功"),
        "a retry may well succeed; do not tell the user otherwise"
    );
    assert!(message.contains(codes::UPDATE_NO_VERSIONED_EXE));

    let exe = Path::new(r"C:\Edge\Application").join(PV).join(EXE_NAME);
    let message = pending.message(Some((&exe, "退出码 0")));
    assert!(message.contains(&exe.display().to_string()));
    assert!(message.contains("退出码 0"));
    assert!(!message.contains(codes::UPDATE_NO_VERSIONED_EXE));

    let unknown = PendingUpdate {
        pv: None,
        opv: None,
        versioned_exe: None,
    };
    let message = unknown.message(None);
    assert!(!message.contains('→'));
    assert!(!message.contains(codes::PLACEHOLDER_VERSIONS));
    assert!(!message.contains(codes::PLACEHOLDER_PV));
}
