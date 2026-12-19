//! SSH 私钥路径规范化。
//!
//! 表单提示让用户填 `~/.ssh/id_ed25519`，但 `russh::keys::load_secret_key` 直接按
//! 字面路径读文件、不做 `~` 展开，因此读取前由宿主统一展开，避免用户照着提示填却
//! 报「load key: no such file」。

use std::path::PathBuf;

/// 主目录缩写前缀。仅 `~` 自己、`~/…`、`~\…` 视为缩写；`~user/…` 不支持，按原样返回。
const HOME_PREFIX: &str = "~";

/// 把 `~` 开头的私钥路径展开为当前用户主目录。
///
/// - `~` / `~/a/b` / `~\a\b` → 主目录（或主目录下的相对段）；
/// - 绝对路径、相对路径、`~user/…` 原样返回（相对路径交给 `russh` 按工作目录解析）；
/// - 取不到主目录时同样原样返回，把失败留给后续读取，错误信息仍是路径本身；
/// - 首尾空白先裁剪，避免粘贴时带入的空白被当成路径的一部分。
pub fn expand_home(path: &str) -> PathBuf {
    let trimmed = path.trim();
    let Some(rest) = trimmed.strip_prefix(HOME_PREFIX) else {
        return PathBuf::from(trimmed);
    };
    if !is_home_continuation(rest) {
        return PathBuf::from(trimmed);
    }
    let Some(home) = dirs::home_dir() else {
        return PathBuf::from(trimmed);
    };
    let relative = rest.trim_start_matches(['/', '\\']);
    if relative.is_empty() {
        home
    } else {
        home.join(relative)
    }
}

/// `~` 之后只允许紧跟分隔符或结束，否则是 `~user` 形式（不展开）。
fn is_home_continuation(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\')
}

#[cfg(test)]
mod tests {
    use super::expand_home;
    use std::path::PathBuf;

    fn home() -> PathBuf {
        dirs::home_dir().expect("测试环境应有主目录")
    }

    #[test]
    fn expands_tilde_ssh_key() {
        assert_eq!(
            expand_home("~/.ssh/id_ed25519"),
            home().join(".ssh").join("id_ed25519")
        );
        // 反斜杠算不算分隔符由所在系统定：这里只要求 `~\` 换成主目录、后面的部分原样接上。
        assert_eq!(
            expand_home("~\\.ssh\\id_ed25519"),
            home().join(".ssh\\id_ed25519")
        );
        #[cfg(not(windows))]
        assert_eq!(expand_home("~\\.ssh"), home().join(".ssh"));
    }

    #[test]
    fn expands_bare_tilde_to_home() {
        assert_eq!(expand_home("~"), home());
        assert_eq!(expand_home(" ~/ "), home());
    }

    #[test]
    fn keeps_absolute_relative_and_user_prefix_paths() {
        assert_eq!(
            expand_home("C:\\Users\\dev\\.ssh\\id_ed25519"),
            PathBuf::from("C:\\Users\\dev\\.ssh\\id_ed25519")
        );
        assert_eq!(
            expand_home(".ssh/id_ed25519"),
            PathBuf::from(".ssh/id_ed25519")
        );
        // `~user/…` 语义依赖目标用户的 home，宿主不做猜测。
        assert_eq!(
            expand_home("~dev/.ssh/id_ed25519"),
            PathBuf::from("~dev/.ssh/id_ed25519")
        );
    }

    #[test]
    fn trims_surrounding_whitespace() {
        assert_eq!(
            expand_home("  ~/.ssh/id_rsa  "),
            home().join(".ssh").join("id_rsa")
        );
    }
}
