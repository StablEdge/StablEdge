//! 运行时目录与可执行文件的路径约定，加上回环端口预留。
//! 纯函数，从 `ai_runtime.rs` 拆出以守住单文件行数上限。

use std::path::{Path, PathBuf};

/// 所有插件运行时的公共父目录。
pub(super) fn runtimes_root(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::RUNTIME)
        .join(crate::state::paths::AI_RUNTIMES)
}

pub(super) fn reserve_loopback_port() -> Result<u16, String> {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(|error| format!("AI_RUNTIME_PORT_FAILED:{error}"))
}

pub(super) fn bootstrap_uv_exe(root: &Path) -> PathBuf {
    if cfg!(windows) {
        root.join("bootstrap").join("Scripts").join("uv.exe")
    } else {
        root.join("bootstrap").join("bin").join("uv")
    }
}

pub(super) fn project_python_exe(project: &Path) -> PathBuf {
    if cfg!(windows) {
        project.join(".venv").join("Scripts").join("python.exe")
    } else {
        project.join(".venv").join("bin").join("python")
    }
}

/// 在进程启动前，用当前签名插件包中的脚本替换安装期副本。
///
/// 运行时依赖和模型不动，因此插件只更新 companion 时无需重装。先写临时文件并保留
/// 旧副本，避免写盘中断把一个可启动的运行时变成半截脚本。
pub(super) fn refresh_companion(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "AI_RUNTIME_COMPANION_REFRESH_FAILED:missing parent".to_owned())?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("AI_RUNTIME_COMPANION_REFRESH_FAILED:{error}"))?;
    let nonce = uuid::Uuid::new_v4().simple();
    let temp = parent.join(format!(".companion-{nonce}.tmp"));
    let backup = parent.join(format!(".companion-{nonce}.bak"));
    std::fs::write(&temp, bytes)
        .map_err(|error| format!("AI_RUNTIME_COMPANION_REFRESH_FAILED:{error}"))?;

    if path.exists() {
        if let Err(error) = std::fs::rename(path, &backup) {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("AI_RUNTIME_COMPANION_REFRESH_FAILED:{error}"));
        }
    }
    if let Err(error) = std::fs::rename(&temp, path) {
        let _ = std::fs::rename(&backup, path);
        let _ = std::fs::remove_file(&temp);
        return Err(format!("AI_RUNTIME_COMPANION_REFRESH_FAILED:{error}"));
    }
    let _ = std::fs::remove_file(backup);
    Ok(())
}
