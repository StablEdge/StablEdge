//! 本地终端工作目录的创建与 Windows verbatim 路径规范化。

use std::path::{Path, PathBuf};

pub(super) fn ensure_cwd_for_spawn(cwd: &Path) -> PathBuf {
    if let Err(error) = std::fs::create_dir_all(cwd) {
        tracing::warn!(path = %cwd.display(), %error, "failed to ensure terminal cwd");
    }
    PathBuf::from(shell_path_display(cwd))
}

/// 供 shell bootstrap（`cd` / `Set-Location`）使用；UNC 保留网络路径语义。
pub(super) fn shell_path_display(cwd: &Path) -> String {
    let raw = cwd.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    if let Some(unc) = stripped.strip_prefix(r"UNC\") {
        format!(r"\\{unc}")
    } else {
        stripped.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_windows_extended_path_prefix() {
        let cwd = PathBuf::from(r"\\?\D:\日常工作\崇远");
        assert_eq!(
            ensure_cwd_for_spawn(&cwd),
            PathBuf::from(r"D:\日常工作\崇远")
        );
    }
}
