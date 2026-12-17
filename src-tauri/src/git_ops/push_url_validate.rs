//! 远端 / 推送地址的校验：只看字符串的形态，不碰仓库。
//!
//! 接受三类：
//! - 带协议的地址，协议在 [`pc::URL_SCHEMES`] 里（含 `file://`）；
//! - 本机绝对路径，按宿主系统的规则判（[`Path::is_absolute`]）：Windows 上是带盘符或 UNC 的
//!   完整路径，其他系统上是 `/` 开头的路径；
//! - scp 形式 `[user@]host:path`。
//!
//! 拒绝：`-` 开头（git 会当成选项）、含控制字符或空格以外的空白、内嵌密码、远端助手形式
//! `<名字>::<地址>`（`ext::` 之类会让 git 去执行外部程序）、相对路径。
//!
//! 空格只在本机绝对路径里放行（用户目录带空格很常见；地址按单个参数传给 git，不经 shell），
//! 带协议的地址和 scp 形式里照旧拒。
//!
//! 盘符路径不走 scp 那一支：单字母「主机」一律不当主机名（与 `git_status/forge.rs` 展示时的
//! 判断一致），所以 `C:repo` 这种相对盘符的写法也被拒。

use std::path::Path;

use crate::git_status::error::GitStatusError;

use super::codes;
use super::push_constants as pc;

pub(super) fn invalid_url(message: impl Into<String>) -> GitStatusError {
    GitStatusError::new(codes::INVALID_URL, message.into())
}

fn is_helper_name_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || pc::REMOTE_HELPER_NAME_PUNCT.contains(&ch)
}

/// 任何形式的地址里都不允许的字符：控制字符，以及空格以外的空白（制表符、换行、全角空格等）。
fn is_forbidden_char(ch: char) -> bool {
    ch.is_control() || (ch.is_whitespace() && ch != pc::PATH_SPACE)
}

/// 远端助手形式 `<名字>::<地址>`：git 会去找名为 `git-remote-<名字>` 的程序来执行。
fn is_remote_helper_form(url: &str) -> bool {
    let name_end = url
        .find(|ch: char| !is_helper_name_char(ch))
        .unwrap_or(url.len());
    url[name_end..].starts_with(pc::REMOTE_HELPER_SEPARATOR)
}

/// scp 形式冒号前的部分 `[user@]host`：不含 `/`，主机名至少 [`pc::SCP_HOST_MIN_CHARS`] 个字符。
fn is_scp_host(head: &str) -> bool {
    let host = head.rsplit_once('@').map_or(head, |(_, host)| host);
    !head.contains('/') && host.chars().count() >= pc::SCP_HOST_MIN_CHARS
}

/// 校验地址，返回去掉首尾空白后的原文。接受与拒绝的范围见模块说明。
pub(super) fn validate_url(url: &str) -> Result<String, GitStatusError> {
    let url = url.trim();
    if url.is_empty() || url.starts_with('-') || url.chars().any(is_forbidden_char) {
        return Err(invalid_url(format!("地址不合法: {url}")));
    }
    if is_remote_helper_form(url) {
        return Err(invalid_url(format!("不支持「名字::地址」这种写法: {url}")));
    }
    if Path::new(url).is_absolute() {
        return Ok(url.to_string());
    }
    if url.contains(pc::PATH_SPACE) {
        return Err(invalid_url(format!("地址里不能有空格: {url}")));
    }
    if let Some((scheme_end, rest)) = url
        .find(pc::URL_SCHEME_SEPARATOR)
        .map(|i| (i, &url[i + pc::URL_SCHEME_SEPARATOR.len()..]))
    {
        let scheme = &url[..scheme_end + pc::URL_SCHEME_SEPARATOR.len()];
        if !pc::URL_SCHEMES
            .iter()
            .any(|s| s.eq_ignore_ascii_case(scheme))
        {
            return Err(invalid_url(format!("不支持的地址协议: {scheme}")));
        }
        let authority = rest.split('/').next().unwrap_or_default();
        if let Some((userinfo, _)) = authority.rsplit_once('@') {
            if userinfo.contains(':') {
                return Err(invalid_url(
                    "地址里不能包含密码或令牌，请改用凭据管理器或 SSH",
                ));
            }
        }
        return Ok(url.to_string());
    }
    match url.split_once(':') {
        Some((head, path)) if is_scp_host(head) && !path.is_empty() => Ok(url.to_string()),
        _ => Err(invalid_url(format!("无法识别的地址: {url}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_rejected(url: &str) {
        assert_eq!(
            validate_url(url).unwrap_err().code,
            codes::INVALID_URL,
            "{url}"
        );
    }

    #[test]
    fn accepts_scheme_and_scp_urls() {
        for good in [
            "https://github.com/a/b.git",
            "git@gitlab.example.com:team/app.git",
            "ssh://git@host:2222/a/b.git",
            "https://user@gitee.com/a/b.git",
            "file:///srv/git/mirror.git",
            "file:///C:/repos/mirror.git",
        ] {
            assert_eq!(validate_url(good).unwrap(), good, "{good}");
        }
    }

    #[test]
    fn rejects_malformed_and_credential_urls() {
        for bad in [
            "",
            "-oProxyCommand=evil",
            "https://user:token@github.com/a/b.git",
            "ftp://host/a",
            "https://host/a b",
            "plainword",
        ] {
            assert_rejected(bad);
        }
    }

    /// 绝对路径按宿主系统的规则判：本系统的写法接受，另一种系统的写法不认。
    #[test]
    fn accepts_absolute_paths_of_the_host_system_only() {
        let windows: &[&str] = &[
            r"C:\repos\mirror.git",
            "C:/repos/mirror.git",
            r"\\server\share\mirror.git",
        ];
        let unix: &[&str] = &["/srv/git/mirror.git"];
        let (native, foreign) = if cfg!(windows) {
            (windows, unix)
        } else {
            (unix, windows)
        };
        for path in native {
            assert_eq!(validate_url(path).unwrap(), *path, "{path}");
        }
        for path in foreign {
            assert_rejected(path);
        }
    }

    /// 空格只在本机绝对路径里放行；另一种系统的写法、其余形式、其余空白照旧拒。
    #[test]
    fn spaces_are_accepted_in_absolute_paths_only() {
        let windows: &[&str] = &[r"C:\Users\A B\repo", r"\\server\my share\mirror.git"];
        let unix: &[&str] = &["/home/a b/repo"];
        let (native, foreign) = if cfg!(windows) {
            (windows, unix)
        } else {
            (unix, windows)
        };
        for path in native {
            assert_eq!(validate_url(path).unwrap(), *path, "{path}");
            // 首尾的空白照旧裁掉。
            assert_eq!(validate_url(&format!("  {path} ")).unwrap(), *path);
            for other_blank in ['\t', '\n', '\u{3000}'] {
                assert_rejected(&format!("{path}{other_blank}x"));
            }
        }
        for path in foreign {
            assert_rejected(path);
        }
        for bad in [
            "git@host.example.com:team/my app.git",
            "my repo/mirror.git",
            "./my repo",
            "ssh://host/my app.git",
            "file:///srv/my repo",
            "ext::sh -c x",
        ] {
            assert_rejected(bad);
        }
    }

    #[test]
    fn rejects_relative_paths() {
        for bad in [
            "mirror.git",
            "./mirror.git",
            "../mirror.git",
            "repos/mirror.git",
            "C:mirror.git",
        ] {
            assert_rejected(bad);
        }
    }

    #[test]
    fn rejects_remote_helper_form() {
        for bad in [
            "ext::sh",
            "ext::ssh://host/a.git",
            "fd::17",
            "my-helper::addr",
        ] {
            assert_rejected(bad);
        }
    }

    #[test]
    fn single_letter_host_is_not_scp() {
        assert_rejected("h:team/app.git");
        assert_rejected("git@h:team/app.git");
        assert!(validate_url("gh:team/app.git").is_ok());
    }
}
