//! sidecar 二进制 / Python 解释器查找（P7-7 PR-G 拆分）。
//!
//! - [`find_sidecar_path`]：仅 debug 构建优先 dev `python/app/main.py`；release
//!   只用冻结包，按 `agent-sidecar(.exe)` / 平台三元组后缀名 / `binaries/` 子目录
//!   依次查找。
//! - [`find_python_exe`]：先在 `PATH` 探 `python` / `python3` / `py`；
//!   未命中再扫平台常见安装目录（Windows 的 `C:\software\anaconda3`、
//!   `~/AppData/Local/Programs/Python` 等）。
//!
//! `resource_check.rs` 在 P3 阶段对 sidecar 二进制存在性做严格判定，
//! 与 [`find_sidecar_path`] 保持同口径。

use super::codes;
use super::error::SidecarStartError;
use super::locate::{select_sidecar_path, SidecarLocation};

pub(crate) fn find_python_exe() -> Result<String, SidecarStartError> {
    for candidate in ["python", "python3", "py"] {
        let mut cmd = std::process::Command::new(candidate);
        cmd.arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        crate::process::no_window::apply_std(&mut cmd);
        let check = cmd.status();
        if let Ok(status) = check {
            if status.success() {
                tracing::info!("Found Python interpreter: {}", candidate);
                return Ok(candidate.to_string());
            }
        }
    }

    // PATH search failed — probe common installation directories
    let mut extra: Vec<std::path::PathBuf> = Vec::new();
    let home = dirs::home_dir().unwrap_or_default();

    #[cfg(target_os = "windows")]
    {
        for base in [
            std::path::PathBuf::from(r"C:\software\anaconda3"),
            std::path::PathBuf::from(r"C:\software\miniconda3"),
            std::path::PathBuf::from(r"C:\Anaconda3"),
            std::path::PathBuf::from(r"C:\Miniconda3"),
            std::path::PathBuf::from(r"C:\Python3"),
            std::path::PathBuf::from(r"C:\Python39"),
            std::path::PathBuf::from(r"C:\Python310"),
            std::path::PathBuf::from(r"C:\Python311"),
            std::path::PathBuf::from(r"C:\Python312"),
            std::path::PathBuf::from(r"C:\Python313"),
            home.join("anaconda3"),
            home.join("miniconda3"),
            home.join("Anaconda3"),
            home.join("Miniconda3"),
        ] {
            extra.push(base.join("python.exe"));
        }
        let local_programs = home.join(r"AppData\Local\Programs\Python");
        if let Ok(entries) = std::fs::read_dir(&local_programs) {
            for entry in entries.flatten() {
                extra.push(entry.path().join("python.exe"));
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        for rel in [
            "anaconda3/bin/python3",
            "miniconda3/bin/python3",
            ".pyenv/shims/python3",
            ".local/bin/python3",
        ] {
            extra.push(home.join(rel));
        }
        extra.push(std::path::PathBuf::from("/usr/local/bin/python3"));
        extra.push(std::path::PathBuf::from("/opt/homebrew/bin/python3"));
    }

    for path in &extra {
        if !path.exists() {
            continue;
        }
        let mut cmd = std::process::Command::new(path);
        cmd.arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        crate::process::no_window::apply_std(&mut cmd);
        let check = cmd.status();
        if let Ok(status) = check {
            if status.success() {
                let s = path.to_string_lossy().to_string();
                tracing::info!("Found Python interpreter at common path: {}", s);
                return Ok(s);
            }
        }
    }

    Err(SidecarStartError::new(
        codes::PYTHON_NOT_FOUND,
        "No Python interpreter found. Tried: python, python3, py and common install paths. \
         Please ensure Python is installed and available in PATH.",
        false,
    ))
}

/// debug 构建的编译期 manifest 目录（`<repo>/src-tauri`），不依赖 target 目录位置；
/// release 构建为 `None`（release 也不查源码，见 `find_sidecar_path`）。
fn dev_manifest_dir() -> Option<&'static std::path::Path> {
    if cfg!(debug_assertions) {
        Some(std::path::Path::new(env!("CARGO_MANIFEST_DIR")))
    } else {
        None
    }
}

/// debug 构建退回冻结包时的告警：写明文件与修改时间，提醒它可能不是当前源码。
fn warn_frozen_in_debug(path: &std::path::Path) {
    let modified = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|t| chrono::DateTime::<chrono::Local>::from(t).to_rfc3339())
        .unwrap_or_else(|e| format!("unknown ({e})"));
    tracing::warn!(
        path = %path.display(),
        modified = %modified,
        "debug build is using a FROZEN PyInstaller sidecar, not python/app/main.py; \
         it may be stale and not match current source (new routes may 404)"
    );
}

pub(crate) fn find_sidecar_path() -> Result<std::path::PathBuf, SidecarStartError> {
    let exe_dir = std::env::current_exe()
        .map_err(|e| {
            SidecarStartError::new(
                codes::BINARY_NOT_FOUND,
                format!("Cannot find current exe: {e}"),
                false,
            )
        })?
        .parent()
        .ok_or_else(|| {
            SidecarStartError::new(codes::BINARY_NOT_FOUND, "Cannot find exe parent dir", false)
        })?
        .to_path_buf();

    // 冻结包程序名按形态取自 crate::product::SIDECAR_BIN_STEM（见 locate::frozen_candidates）。
    // release 只用冻结包：exe 回退三级可能落到普通用户可写的盘符根（见 locate.rs）。
    let allow_source = cfg!(debug_assertions);
    match select_sidecar_path(&exe_dir, dev_manifest_dir(), allow_source, |p| p.exists()) {
        Ok(SidecarLocation::Source(path)) => {
            tracing::info!("Using dev Python sidecar: {:?}", path);
            Ok(path)
        }
        Ok(SidecarLocation::Frozen(path)) => {
            if cfg!(debug_assertions) {
                warn_frozen_in_debug(&path);
            }
            Ok(path)
        }
        Err(searched) => Err(SidecarStartError::new(
            codes::BINARY_NOT_FOUND,
            format!("Sidecar binary not found. Searched: {searched:?}"),
            false,
        )),
    }
}
