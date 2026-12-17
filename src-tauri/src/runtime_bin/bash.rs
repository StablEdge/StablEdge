//! 受控 Bash 的定位。Bash 不随包带，各平台只认固定位置，不查 PATH。

use std::path::PathBuf;

/// 不用 `/bin/bash`：沙箱按 Bash 的父目录做只读绑定，而 `/bin` 在 Ubuntu / Debian /
/// Fedora 上是指向 `/usr/bin` 的符号链接，绑定必须用真实目录。
#[cfg(target_os = "linux")]
pub(super) const LINUX_BASH_PATH: &str = "/usr/bin/bash";

/// 解析受控 Bash。Windows 只接受 Git for Windows 的标准完整安装布局，不查 PATH；
/// macOS 固定系统 `/bin/bash`。
/// Linux 固定 `/usr/bin/bash`，同样不查 PATH；其他平台不提供受控 Bash。
#[allow(clippy::needless_return)]
pub fn bash_exe() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut candidates = Vec::new();
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            candidates.push(
                PathBuf::from(program_files)
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
        if let Some(program_files_x86) = std::env::var_os("ProgramFiles(x86)") {
            candidates.push(
                PathBuf::from(program_files_x86)
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(local_app_data)
                    .join("Programs")
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
        return candidates.into_iter().find_map(|candidate| {
            let canonical = candidate.canonicalize().ok()?;
            let root = canonical.parent()?.parent()?;
            if root.join("cmd").join("git.exe").is_file()
                && root.join("usr").join("bin").is_dir()
                && root.join("mingw64").is_dir()
            {
                Some(super::strip_verbatim_prefix(canonical))
            } else {
                None
            }
        });
    }
    #[cfg(target_os = "macos")]
    {
        let candidate = PathBuf::from("/bin/bash");
        return candidate.is_file().then_some(candidate);
    }
    #[cfg(target_os = "linux")]
    {
        let candidate = PathBuf::from(LINUX_BASH_PATH);
        return candidate.is_file().then_some(candidate);
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        None
    }
}
