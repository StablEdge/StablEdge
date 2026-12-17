//! 资源存在性检查的行为级回归。

use super::*;
use tempfile::tempdir;

/// 构造一个**深嵌套**的 exe_dir，保证 `dev_sidecar_main` 内的
/// `../../../` 在词法解析后仍落在 tempdir 之内——避免开发机上恰好
/// 存在 `C:\Users\<X>\AppData\python\app\main.py` 这类真实路径污染
/// 测试结果。
fn isolated_exe_dir() -> tempfile::TempDir {
    let td = tempdir().unwrap();
    // `dev_sidecar_main` 走 3 层 `..`，加上 exe_dir 自身一层 = 4。
    // 嵌 5 层 `lvlN` 让解析后停在 `td/lvl1`，这一层我们一定不会创建
    // `python/app/main.py`。
    let nested = td
        .path()
        .join("lvl1")
        .join("lvl2")
        .join("lvl3")
        .join("lvl4")
        .join("lvl5");
    std::fs::create_dir_all(&nested).unwrap();
    // 注意：返回 td（保活 root），通过 `td.path().join(...)` 调用方
    // 用 `nested_exe_dir` 路径访问。我们把约定封装在下面 helper：
    td
}

fn nested_exe_path(td: &tempfile::TempDir) -> std::path::PathBuf {
    td.path()
        .join("lvl1")
        .join("lvl2")
        .join("lvl3")
        .join("lvl4")
        .join("lvl5")
}

#[test]
fn missing_sidecar_and_python_produces_all_reports() {
    let exe_root = isolated_exe_dir();
    let exe_dir = nested_exe_path(&exe_root);
    let res_dir = tempdir().unwrap();
    let rg_missing = crate::runtime_bin::resolve_rg(res_dir.path()).is_none();

    let report = verify_critical_resources(&exe_dir, res_dir.path());

    assert_eq!(
        report.len(),
        8 + usize::from(rg_missing),
        "expected eight bundled resources plus rg only when PATH has no fallback; got {:?}",
        report
    );
    assert!(report
        .iter()
        .any(|r| r.code == codes::SIDECAR_BINARY_MISSING && r.fatal));
    assert!(report
        .iter()
        .any(|r| r.code == codes::BUNDLED_PYTHON_MISSING && !r.fatal));
    assert!(report
        .iter()
        .any(|r| r.code == codes::BUNDLED_NODE_MISSING && !r.fatal));
    assert!(report
        .iter()
        .any(|r| r.code == codes::BUNDLED_TSX_MISSING && r.fatal));
    assert!(report
        .iter()
        .any(|r| r.code == codes::PORTABLE_GIT_MISSING && !r.fatal));
    assert!(report
        .iter()
        .any(|r| r.code == codes::OFFICE_WORKER_MISSING && !r.fatal));
    assert_eq!(
        report
            .iter()
            .any(|r| r.code == codes::RIPGREP_MISSING && !r.fatal),
        rg_missing
    );
    assert!(report
        .iter()
        .any(|r| r.code == codes::TERMINAL_BASH_INTEGRATION_MISSING));
    assert!(report
        .iter()
        .any(|r| r.code == codes::FFMPEG_MISSING && !r.fatal));
}

#[test]
fn dev_main_present_satisfies_sidecar_branch() {
    let exe_root = isolated_exe_dir();
    let exe_dir = nested_exe_path(&exe_root);
    let dev_main = dev_sidecar_main(&exe_dir);
    std::fs::create_dir_all(dev_main.parent().unwrap()).unwrap();
    std::fs::write(&dev_main, "# dev sidecar").unwrap();

    let res_dir = tempdir().unwrap();
    let report = verify_critical_resources(&exe_dir, res_dir.path());

    assert!(!report
        .iter()
        .any(|r| r.code == codes::SIDECAR_BINARY_MISSING));
    assert!(report
        .iter()
        .any(|r| r.code == codes::BUNDLED_PYTHON_MISSING));
}

#[test]
fn disallowed_dev_main_present_does_not_satisfy_sidecar_branch() {
    let exe_root = isolated_exe_dir();
    let exe_dir = nested_exe_path(&exe_root);
    let dev_main = dev_sidecar_main(&exe_dir);
    std::fs::create_dir_all(dev_main.parent().unwrap()).unwrap();
    std::fs::write(&dev_main, "# planted sidecar").unwrap();

    let res_dir = tempdir().unwrap();
    let allowed = verify_critical_resources_with(&exe_dir, res_dir.path(), true);
    assert!(!allowed
        .iter()
        .any(|r| r.code == codes::SIDECAR_BINARY_MISSING));

    let report = verify_critical_resources_with(&exe_dir, res_dir.path(), false);
    assert!(report
        .iter()
        .any(|r| r.code == codes::SIDECAR_BINARY_MISSING && r.fatal));
    assert!(report
        .iter()
        .any(|r| r.code == codes::BUNDLED_TSX_MISSING && r.fatal));
}

#[test]
fn prod_binary_present_also_satisfies_sidecar_branch() {
    let exe_root = isolated_exe_dir();
    let exe_dir = nested_exe_path(&exe_root);
    let plain = sidecar_binary_candidates(&exe_dir)[0].clone();
    std::fs::write(&plain, b"#!/bin/echo prod").unwrap();

    let res_dir = tempdir().unwrap();
    let report = verify_critical_resources(&exe_dir, res_dir.path());

    assert!(!report
        .iter()
        .any(|r| r.code == codes::SIDECAR_BINARY_MISSING));
}

#[test]
fn fully_satisfied_returns_empty_report() {
    let exe_root = isolated_exe_dir();
    let exe_dir = nested_exe_path(&exe_root);
    let plain = sidecar_binary_candidates(&exe_dir)[0].clone();
    std::fs::write(&plain, b"x").unwrap();

    let res_dir = tempdir().unwrap();
    let py = crate::runtime_bin::python_exe(res_dir.path());
    std::fs::create_dir_all(py.parent().unwrap()).unwrap();
    std::fs::write(&py, b"x").unwrap();

    let node = crate::runtime_bin::node_exe(res_dir.path());
    std::fs::create_dir_all(node.parent().unwrap()).unwrap();
    std::fs::write(&node, b"x").unwrap();

    let tsx = crate::runtime_bin::tsx_entry(res_dir.path());
    std::fs::create_dir_all(tsx.parent().unwrap()).unwrap();
    std::fs::write(&tsx, b"x").unwrap();

    let git = crate::runtime_bin::git_exe(res_dir.path());
    std::fs::create_dir_all(git.parent().unwrap()).unwrap();
    std::fs::write(&git, b"x").unwrap();

    let office_worker = res_dir.path().join("office-worker").join("worker.mjs");
    std::fs::create_dir_all(office_worker.parent().unwrap()).unwrap();
    std::fs::write(&office_worker, b"x").unwrap();

    let rg = crate::runtime_bin::rg_exe(res_dir.path());
    std::fs::create_dir_all(rg.parent().unwrap()).unwrap();
    std::fs::write(&rg, b"x").unwrap();

    let ffmpeg = crate::runtime_bin::ffmpeg_exe(res_dir.path());
    std::fs::create_dir_all(ffmpeg.parent().unwrap()).unwrap();
    std::fs::write(&ffmpeg, b"x").unwrap();

    let bash_integration = res_dir
        .path()
        .join(crate::terminal::constants::BASH_INTEGRATION_RELATIVE_PATH);
    std::fs::create_dir_all(bash_integration.parent().unwrap()).unwrap();
    std::fs::write(&bash_integration, b"x").unwrap();

    let report = verify_critical_resources(&exe_dir, res_dir.path());
    assert!(report.is_empty(), "expected empty report, got {:?}", report);
}

#[test]
fn error_code_literals_are_locked() {
    assert_eq!(
        codes::SIDECAR_BINARY_MISSING,
        "RESOURCE_SIDECAR_BINARY_MISSING"
    );
    assert_eq!(
        codes::BUNDLED_PYTHON_MISSING,
        "RESOURCE_BUNDLED_PYTHON_MISSING"
    );
    assert_eq!(codes::BUNDLED_NODE_MISSING, "RESOURCE_BUNDLED_NODE_MISSING");
    assert_eq!(codes::BUNDLED_TSX_MISSING, "RESOURCE_BUNDLED_TSX_MISSING");
    assert_eq!(codes::PORTABLE_GIT_MISSING, "RESOURCE_PORTABLE_GIT_MISSING");
    assert_eq!(
        codes::OFFICE_WORKER_MISSING,
        "RESOURCE_OFFICE_WORKER_MISSING"
    );
    assert_eq!(codes::RIPGREP_MISSING, "RESOURCE_RIPGREP_MISSING");
    assert_eq!(codes::FFMPEG_MISSING, "RESOURCE_FFMPEG_MISSING");
    assert_eq!(
        codes::TERMINAL_BASH_INTEGRATION_MISSING,
        "RESOURCE_TERMINAL_BASH_INTEGRATION_MISSING"
    );
}
