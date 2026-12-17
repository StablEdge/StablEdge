//! 仓库远端与上游跟踪状态（best-effort 展示元数据）。
//!
//! - [`load_remotes`]：读 `remote.*.url / pushurl`，经 [`super::forge`] 识别平台并脱敏；
//! - [`load_tracking`]：当前分支的上游与领先 / 落后数（只读本地 refs，不触网）。

use std::path::Path;

use serde::Serialize;
use specta::Type;

use super::constants as c;
use super::exec::run_git_envs;
use super::forge::{parse_remote_url, GitProvider};

/// 单个远端（地址均已脱敏，不含凭据）。
#[derive(Debug, Clone, Serialize, Type)]
pub struct GitRemoteInfo {
    pub name: String,
    pub provider: GitProvider,
    /// 主机名；本地路径远端为 `None`。
    pub host: Option<String>,
    /// 仓库路径，如 `owner/repo`。
    pub repo_path: Option<String>,
    pub display_url: String,
    /// 推断的仓库网页地址（可在浏览器打开）。
    pub web_url: Option<String>,
    /// 额外配置的推送地址（`remote.<name>.pushurl`，已脱敏）；为空表示推送到 `display_url`。
    pub push_urls: Vec<String>,
}

/// 分支与上游的跟踪关系。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Type)]
pub struct GitTracking {
    /// 上游短名，如 `origin/main`；未设置上游为 `None`。
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// 上游已配置但远端分支已被删除。
    pub upstream_gone: bool,
}

/// 读取全部远端；失败或没有远端返回空列表。
pub async fn load_remotes(repo_root: &Path, envs: &[(&str, &str)]) -> Vec<GitRemoteInfo> {
    let args = [
        c::ARG_CONFIG,
        c::ARG_CONFIG_NUL,
        c::ARG_GET_REGEXP,
        c::REMOTE_URL_PATTERN,
    ];
    match run_git_envs(&args, repo_root, envs).await {
        Ok(out) if out.exit_code == Some(0) => parse_remote_config(&out.stdout),
        _ => Vec::new(),
    }
}

/// 解析 `git config -z --get-regexp` 输出为远端列表（`origin` 置顶，其余保持配置顺序）。
pub fn parse_remote_config(stdout: &[u8]) -> Vec<GitRemoteInfo> {
    let text = String::from_utf8_lossy(stdout);
    let mut remotes: Vec<GitRemoteInfo> = Vec::new();
    for entry in text.split('\0').filter(|e| !e.is_empty()) {
        let Some((key, value)) = entry.split_once('\n') else {
            continue;
        };
        let Some(rest) = key.strip_prefix(c::REMOTE_KEY_PREFIX) else {
            continue;
        };
        if let Some(name) = rest.strip_suffix(c::REMOTE_KEY_PUSHURL_SUFFIX) {
            let display = parse_remote_url(value).display_url;
            remote_entry(&mut remotes, name).push_urls.push(display);
        } else if let Some(name) = rest.strip_suffix(c::REMOTE_KEY_URL_SUFFIX) {
            let remote = remote_entry(&mut remotes, name);
            // 多个 url 时以第一个为准（与 git fetch 行为一致）。
            if remote.display_url.is_empty() {
                apply_url(remote, value);
            }
        }
    }
    remotes.retain(|r| !r.display_url.is_empty());
    remotes.sort_by_key(|r| r.name != c::DEFAULT_REMOTE_NAME);
    remotes
}

fn remote_entry<'a>(remotes: &'a mut Vec<GitRemoteInfo>, name: &str) -> &'a mut GitRemoteInfo {
    if let Some(index) = remotes.iter().position(|r| r.name == name) {
        return &mut remotes[index];
    }
    remotes.push(GitRemoteInfo {
        name: name.to_string(),
        provider: GitProvider::Other,
        host: None,
        repo_path: None,
        display_url: String::new(),
        web_url: None,
        push_urls: Vec::new(),
    });
    remotes.last_mut().expect("just pushed")
}

fn apply_url(remote: &mut GitRemoteInfo, raw: &str) {
    let parsed = parse_remote_url(raw);
    remote.provider = parsed.provider;
    remote.host = parsed.host;
    remote.repo_path = parsed.repo_path;
    remote.display_url = parsed.display_url;
    remote.web_url = parsed.web_url;
}

/// 当前分支的跟踪状态；游离 HEAD 或读取失败返回默认值。
pub async fn load_tracking(
    repo_root: &Path,
    envs: &[(&str, &str)],
    branch: Option<&str>,
) -> GitTracking {
    let Some(branch) = branch else {
        return GitTracking::default();
    };
    let reference = format!("{}{branch}", c::REFS_HEADS_PREFIX);
    let mut all_envs: Vec<(&str, &str)> = envs.to_vec();
    all_envs.extend_from_slice(c::LOCALE_ENV);
    let args = [c::ARG_FOR_EACH_REF, c::TRACKING_FORMAT, reference.as_str()];
    match run_git_envs(&args, repo_root, &all_envs).await {
        Ok(out) if out.exit_code == Some(0) => {
            let text = String::from_utf8_lossy(&out.stdout);
            let line = text.lines().next().unwrap_or_default();
            let (upstream, track) = line.split_once('\0').unwrap_or((line, ""));
            parse_tracking(upstream, track)
        }
        _ => GitTracking::default(),
    }
}

/// 解析上游短名与 `%(upstream:track,nobracket)`（如 `ahead 2, behind 1` / `gone`）。
pub fn parse_tracking(upstream: &str, track: &str) -> GitTracking {
    let upstream = upstream.trim();
    if upstream.is_empty() {
        return GitTracking::default();
    }
    let mut tracking = GitTracking {
        upstream: Some(upstream.to_string()),
        ..GitTracking::default()
    };
    for part in track.split(',').map(str::trim) {
        if part == c::TRACK_GONE {
            tracking.upstream_gone = true;
        } else if let Some(n) = part.strip_prefix(c::TRACK_AHEAD) {
            tracking.ahead = n.trim().parse().unwrap_or_default();
        } else if let Some(n) = part.strip_prefix(c::TRACK_BEHIND) {
            tracking.behind = n.trim().parse().unwrap_or_default();
        }
    }
    tracking
}

/// 游离 HEAD 时的短提交号。
pub async fn load_head_short(repo_root: &Path, envs: &[(&str, &str)]) -> Option<String> {
    rev_parse_head(
        repo_root,
        envs,
        &[c::ARG_REV_PARSE, c::ARG_SHORT, c::ARG_HEAD],
    )
    .await
}

/// 当前提交的完整提交号（CI 状态按它查询）；空仓库为 `None`。
pub async fn load_head_commit(repo_root: &Path, envs: &[(&str, &str)]) -> Option<String> {
    rev_parse_head(repo_root, envs, &[c::ARG_REV_PARSE, c::ARG_HEAD]).await
}

async fn rev_parse_head(repo_root: &Path, envs: &[(&str, &str)], args: &[&str]) -> Option<String> {
    let out = run_git_envs(args, repo_root, envs).await.ok()?;
    if out.exit_code != Some(0) {
        return None;
    }
    let short = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!short.is_empty()).then_some(short)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_remote_config_with_pushurls_and_origin_first() {
        let raw = b"remote.github.url\nhttps://tok@github.com/alice/app.git\0\
remote.origin.url\ngit@gitlab.example.com:team/app.git\0\
remote.origin.pushurl\ngit@gitlab.example.com:team/app.git\0\
remote.origin.pushurl\nhttps://x:secret@gitee.com/alice/app.git\0";
        let remotes = parse_remote_config(raw);
        assert_eq!(remotes.len(), 2);
        assert_eq!(remotes[0].name, "origin");
        assert_eq!(remotes[0].provider, GitProvider::Gitlab);
        assert_eq!(remotes[0].push_urls.len(), 2);
        assert_eq!(remotes[0].push_urls[1], "https://gitee.com/alice/app.git");
        assert_eq!(remotes[1].provider, GitProvider::Github);
        assert!(!remotes[1].display_url.contains("tok"));
    }

    #[test]
    fn remote_names_with_dots_are_kept() {
        let remotes = parse_remote_config(b"remote.my.mirror.url\nhttps://gitee.com/a/b.git\0");
        assert_eq!(remotes[0].name, "my.mirror");
        assert_eq!(remotes[0].provider, GitProvider::Gitee);
    }

    #[test]
    fn parses_tracking_variants() {
        assert_eq!(parse_tracking("", ""), GitTracking::default());
        let both = parse_tracking("origin/main", "ahead 2, behind 1");
        assert_eq!((both.ahead, both.behind), (2, 1));
        assert_eq!(both.upstream.as_deref(), Some("origin/main"));
        assert_eq!(parse_tracking("origin/x", "behind 3").behind, 3);
        assert!(parse_tracking("origin/x", "gone").upstream_gone);
        let synced = parse_tracking("origin/x", "");
        assert_eq!((synced.ahead, synced.behind), (0, 0));
    }
}
