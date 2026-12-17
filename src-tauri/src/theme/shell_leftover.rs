//! 覆盖更新留下的资源管理器扩展旧文件清理。
//!
//! 安装包在 DLL 被 explorer / dllhost 占着时把它改名成 `.old`（再占着退到 `.old2`）让出原名
//! （见 `windows/hooks.nsi` 的 `StablEdgeThemeShellRetireDll`）；旧进程放手前删不掉，所以由主程序
//! 每次启动顺手删。仍被占着就留到下次，失败不影响启动，也不记错误日志。

use std::path::Path;

/// 改名后的旧 DLL；必须和 hooks.nsi 的 `STABLEDGE_THEME_SHELL_DLL_OLD` / `_OLD2` 一致。
pub const RETIRED_DLL_NAMES: [&str; 2] = [
    "stabledge_theme_shell.dll.old",
    "stabledge_theme_shell.dll.old2",
];

/// 删掉安装目录（Windows 下即资源目录）里的旧 DLL。
pub fn sweep_retired_dll(resource_dir: &Path) {
    for name in RETIRED_DLL_NAMES {
        let path = resource_dir.join(name);
        if path.is_file() {
            // 仍被旧进程加载时会失败：下次启动再删，这里不报错。
            let _ = std::fs::remove_file(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_retired_files_and_keeps_the_live_dll() {
        let dir = tempfile::tempdir().expect("tempdir");
        let live = dir.path().join("stabledge_theme_shell.dll");
        std::fs::write(&live, b"live").expect("write live");
        for name in RETIRED_DLL_NAMES {
            std::fs::write(dir.path().join(name), b"old").expect("write old");
        }
        sweep_retired_dll(dir.path());
        for name in RETIRED_DLL_NAMES {
            assert!(!dir.path().join(name).exists(), "{name} should be removed");
        }
        assert!(live.exists());
    }

    #[test]
    fn missing_files_are_ignored() {
        let dir = tempfile::tempdir().expect("tempdir");
        sweep_retired_dll(dir.path());
        sweep_retired_dll(&dir.path().join("absent"));
    }
}
