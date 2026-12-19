//! 内置 runtime 路径布局与 Agent PATH 拼接（自 runtime_bin.rs 原样迁出，避免运行时文件超长）。

use super::*;
use std::path::PathBuf;
use tempfile::tempdir;

#[test]
#[cfg(target_os = "windows")]
fn strip_verbatim_prefix_windows_forms() {
    assert_eq!(
        strip_verbatim_prefix(PathBuf::from(r"\\?\D:\a\b")),
        PathBuf::from(r"D:\a\b")
    );
    assert_eq!(
        strip_verbatim_prefix(PathBuf::from(r"\\?\UNC\srv\share\x")),
        PathBuf::from(r"\\srv\share\x")
    );
    // 非 verbatim 原样返回。
    assert_eq!(
        strip_verbatim_prefix(PathBuf::from(r"C:\plain")),
        PathBuf::from(r"C:\plain")
    );
}

#[test]
#[cfg(target_os = "windows")]
fn build_path_strips_verbatim_resource_dir() {
    let res = tempdir().unwrap();
    let res_dir = res.path().canonicalize().unwrap(); // canonicalize 产生 \\?\ 形态
    assert!(res_dir.to_string_lossy().starts_with(r"\\?\"));
    for d in shell_path_prefix_dirs(&res_dir) {
        std::fs::create_dir_all(&d).unwrap();
    }
    let ur = tempdir().unwrap();
    let built = build_agent_shell_path(&res_dir, ur.path(), None);
    let parts: Vec<PathBuf> = std::env::split_paths(&built).collect();
    assert!(!parts.is_empty());
    for p in &parts {
        assert!(
            !p.to_string_lossy().starts_with(r"\\?\"),
            "PATH 条目不得带 verbatim 前缀: {p:?}"
        );
    }
}

#[test]
fn prefix_dirs_lead_with_python() {
    let res = PathBuf::from("res_root");
    let dirs = shell_path_prefix_dirs(&res);
    assert!(
        dirs.first().unwrap().starts_with(res.join(DIR_PYTHON)),
        "bundled python must lead PATH prefix, got {dirs:?}"
    );
}

#[test]
fn build_path_prepends_existing_bundled_dirs_only() {
    let res = tempdir().unwrap();
    let res_dir = res.path();
    let ur = tempdir().unwrap();
    // 只创建 node 目录，python/git 不创建——只有存在的目录应被前置。
    let node_dir = if cfg!(target_os = "windows") {
        res_dir.join(DIR_NODE)
    } else {
        res_dir.join(DIR_NODE).join("bin")
    };
    std::fs::create_dir_all(&node_dir).unwrap();

    let existing = std::env::join_paths([PathBuf::from("X_ORIG")]).unwrap();
    let built = build_agent_shell_path(res_dir, ur.path(), Some(existing.as_os_str()));
    let parts: Vec<PathBuf> = std::env::split_paths(&built).collect();

    assert_eq!(
        parts.first().unwrap(),
        &node_dir,
        "existing bundled dir must lead"
    );
    assert!(
        parts.iter().any(|p| p == &PathBuf::from("X_ORIG")),
        "original PATH must be preserved, got {parts:?}"
    );
    assert!(
        !parts.iter().any(|p| p.ends_with("python")),
        "non-existent bundled python dir must not be injected, got {parts:?}"
    );
}

#[test]
fn build_path_without_existing_is_just_bundled() {
    let res = tempdir().unwrap();
    let res_dir = res.path();
    let ur = tempdir().unwrap();
    for d in shell_path_prefix_dirs(res_dir) {
        std::fs::create_dir_all(&d).unwrap();
    }
    let built = build_agent_shell_path(res_dir, ur.path(), None);
    let parts: Vec<PathBuf> = std::env::split_paths(&built).collect();
    assert_eq!(
        parts.len(),
        shell_path_prefix_dirs(res_dir).len(),
        "with no existing PATH, only bundled dirs remain, got {parts:?}"
    );
}

/// 开关两种取值：true 时 npm-global 排在内置之后、cli-bin 之前；false 时只有 cli-bin。
#[test]
fn build_path_injects_existing_cli_dirs_after_bundled() {
    let res = tempdir().unwrap();
    let ur = tempdir().unwrap();
    // 创建一个内置目录 + 两个 CLI 目录，断言顺序：内置 → CLI → 原 PATH。
    let node_dir = if cfg!(target_os = "windows") {
        res.path().join(DIR_NODE)
    } else {
        res.path().join(DIR_NODE).join("bin")
    };
    std::fs::create_dir_all(&node_dir).unwrap();
    let npm_bin = npm_global_bin_dir(ur.path());
    let cli_bin = cli_bin_dir(ur.path());
    std::fs::create_dir_all(&npm_bin).unwrap();
    std::fs::create_dir_all(&cli_bin).unwrap();

    let existing = std::env::join_paths([PathBuf::from("X_ORIG")]).unwrap();
    let with = |include_npm_global| {
        let built = build_agent_shell_path_with(
            res.path(),
            ur.path(),
            Some(existing.as_os_str()),
            include_npm_global,
        );
        std::env::split_paths(&built).collect::<Vec<PathBuf>>()
    };
    let parts = with(true);
    assert_eq!(parts[0], node_dir, "bundled runtime must lead");
    assert_eq!(parts[1], npm_bin, "npm-global bin must follow bundled dirs");
    assert_eq!(parts[2], cli_bin, "cli-bin must follow npm-global");
    assert_eq!(parts[3], PathBuf::from("X_ORIG"), "original PATH last");
    let without = with(false);
    let expected = vec![node_dir, cli_bin, PathBuf::from("X_ORIG")];
    assert_eq!(without, expected, "npm-global left out when switched off");
}

/// 开关两种取值下的应用自有 CLI 目录。
#[test]
fn agent_cli_dirs_follow_the_switch() {
    let ur = PathBuf::from("user_root");
    assert_eq!(
        agent_cli_dirs(&ur, true),
        vec![npm_global_bin_dir(&ur), cli_bin_dir(&ur)]
    );
    assert_eq!(agent_cli_dirs(&ur, false), vec![cli_bin_dir(&ur)]);
}

#[test]
fn rg_exe_uses_ripgrep_resource_dir() {
    let res = PathBuf::from("res_root");
    let expected_name = if cfg!(target_os = "windows") {
        "rg.exe"
    } else {
        "rg"
    };

    assert_eq!(rg_exe(&res), res.join(DIR_RIPGREP).join(expected_name));
}

#[test]
fn resolve_rg_prefers_bundled_binary() {
    let res = tempdir().unwrap();
    let rg = rg_exe(res.path());
    std::fs::create_dir_all(rg.parent().unwrap()).unwrap();
    std::fs::write(&rg, b"x").unwrap();

    assert_eq!(resolve_rg(res.path()).as_deref(), Some(rg.as_path()));
}

/// 在 `root` 下按 ffmpeg 的随包布局放一个假文件，返回它的路径。
fn place_ffmpeg(root: &std::path::Path) -> PathBuf {
    let exe = ffmpeg_exe(root);
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"x").unwrap();
    exe
}

#[test]
fn resolve_ffmpeg_prefers_the_packaged_location() {
    let res = tempdir().unwrap();
    let packaged = place_ffmpeg(res.path());
    place_ffmpeg(&res.path().join(DIR_LINUX_SOURCE));

    assert_eq!(resolve_ffmpeg(res.path()), packaged);
}

#[test]
fn resolve_ffmpeg_without_any_copy_stays_at_the_packaged_location() {
    // 系统里装没装 ffmpeg 都一样：不查 PATH，调用方拿到的是包里的位置，按「不存在」处理。
    let res = tempdir().unwrap();

    assert_eq!(resolve_ffmpeg(res.path()), ffmpeg_exe(res.path()));
}

#[test]
#[cfg(target_os = "linux")]
fn resolve_ffmpeg_falls_back_to_the_repo_layout_on_linux() {
    let res = tempdir().unwrap();
    let source = place_ffmpeg(&res.path().join(DIR_LINUX_SOURCE));

    assert_eq!(resolve_ffmpeg(res.path()), source);
}

#[test]
#[cfg(target_os = "linux")]
fn repo_layout_fallback_ignores_directories() {
    let res = tempdir().unwrap();
    let source = ffmpeg_exe(&res.path().join(DIR_LINUX_SOURCE));
    std::fs::create_dir_all(&source).unwrap();

    assert_eq!(resolve_ffmpeg(res.path()), ffmpeg_exe(res.path()));
}

#[test]
#[cfg(not(target_os = "linux"))]
fn resolve_ffmpeg_ignores_the_linux_layer_on_other_platforms() {
    let res = tempdir().unwrap();
    place_ffmpeg(&res.path().join(DIR_LINUX_SOURCE));

    assert_eq!(resolve_ffmpeg(res.path()), ffmpeg_exe(res.path()));
}

#[test]
#[cfg(target_os = "linux")]
fn bash_exe_linux_resolves_usr_bin_bash_only() {
    let expected = PathBuf::from(bash::LINUX_BASH_PATH);
    if expected.is_file() {
        assert_eq!(bash_exe(), Some(expected));
    } else {
        assert_eq!(bash_exe(), None);
    }
}
