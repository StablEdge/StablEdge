//! `git push --porcelain` 结果解析：按 `To <url>` 分段，逐个推送地址给出结果（§6.2）。
//!
//! 部分失败时退出码非零但已有地址成功，必须按地址报告。连接失败的地址在 stdout 里没有
//! 分段，按 stderr 整体分类；受保护分支按各平台特征串识别。

use serde::Serialize;
use specta::Type;

use crate::git_status::exec::{stderr_preview, GitOutput};

use super::auth_env::{classify_failure, combined_lower, has_any};
use super::codes;
use super::push_constants as pc;
use super::push_urls::display;
use crate::git_status::forge::parse_remote_url;

/// 单个推送地址的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PushUrlStatus {
    Pushed,
    UpToDate,
    Rejected,
    Protected,
    Failed,
}

/// 单个推送地址（已脱敏）的结果。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushUrlResult {
    pub url: String,
    pub ok: bool,
    pub status: PushUrlStatus,
    /// 失败时的错误码（`GIT_OPS_PUSH_REJECTED` / `GIT_OPS_AUTH_FAILED` 等）。
    pub code: Option<String>,
    /// 失败原因（已截断脱敏）。
    pub message: String,
}

/// 比较两个地址是否指向同一仓库：git 在 porcelain 里打印的地址会去掉用户名，
/// 按「主机 + 仓库路径」比较，识别不了时退回展示地址。
pub(super) fn same_url(left: &str, right: &str) -> bool {
    let (a, b) = (parse_remote_url(left), parse_remote_url(right));
    match (a.host, a.repo_path, b.host, b.repo_path) {
        (Some(ha), Some(pa), Some(hb), Some(pb)) => {
            ha.eq_ignore_ascii_case(&hb)
                && pa.trim_end_matches(pc::GIT_URL_SUFFIX)
                    == pb.trim_end_matches(pc::GIT_URL_SUFFIX)
        }
        _ => a.display_url == b.display_url,
    }
}

/// 一个地址分段里的引用状态字符。
fn parse_sections(stdout: &str) -> Vec<(String, Vec<char>)> {
    let mut sections: Vec<(String, Vec<char>)> = Vec::new();
    for line in stdout.lines() {
        if let Some(url) = line.strip_prefix(pc::PORCELAIN_TO_PREFIX) {
            sections.push((url.trim().to_string(), Vec::new()));
        } else if line.trim() == pc::PORCELAIN_DONE || line.is_empty() {
            continue;
        } else if let Some((_, flags)) = sections.last_mut() {
            if line.contains('\t') {
                flags.extend(line.chars().next());
            }
        }
    }
    sections
}

fn protected(text: &str) -> bool {
    pc::MARK_PROTECTED
        .iter()
        .any(|(_, marks)| has_any(text, marks))
}

fn failed(url: &str, status: PushUrlStatus, code: &str, message: String) -> GitPushUrlResult {
    GitPushUrlResult {
        url: url.to_string(),
        ok: false,
        status,
        code: Some(code.to_string()),
        message,
    }
}

/// 地址结果里的错误码换回静态常量（未知码按推送失败处理）。
pub(super) fn push_code(code: Option<&str>) -> &'static str {
    const KNOWN: &[&str] = &[
        codes::PUSH_REJECTED,
        codes::PROTECTED_BRANCH,
        codes::AUTH_FAILED,
        codes::HOST_KEY_UNKNOWN,
        codes::NETWORK,
        codes::TIMEOUT,
    ];
    KNOWN
        .iter()
        .find(|known| Some(**known) == code)
        .copied()
        .unwrap_or(codes::PUSH_FAILED)
}

/// 把整体失败输出归到一个地址上。
fn whole_failure(url: &str, out: &GitOutput) -> GitPushUrlResult {
    let text = combined_lower(out);
    let preview = stderr_preview(&out.stderr);
    if protected(&text) {
        return failed(
            url,
            PushUrlStatus::Protected,
            codes::PROTECTED_BRANCH,
            preview,
        );
    }
    if has_any(&text, pc::MARK_REJECTED) {
        return failed(url, PushUrlStatus::Rejected, codes::PUSH_REJECTED, preview);
    }
    let error = classify_failure(out, codes::PUSH_FAILED, pc::ARG_PUSH);
    failed(url, PushUrlStatus::Failed, error.code, error.message)
}

/// 按配置的推送地址（展示形式）逐个给出结果。
pub(super) fn per_url_results(urls: &[String], out: &GitOutput) -> Vec<GitPushUrlResult> {
    let stdout = String::from_utf8_lossy(&out.stdout);
    let sections = parse_sections(&stdout);
    let success = out.exit_code == Some(0);
    let text = combined_lower(out);
    urls.iter()
        .map(|url| {
            let shown = display(url);
            let section = sections.iter().find(|(u, _)| same_url(u, url));
            match section {
                Some((_, flags)) if flags.contains(&pc::FLAG_REJECTED) => {
                    let preview = stderr_preview(&out.stderr);
                    if protected(&text) {
                        failed(
                            &shown,
                            PushUrlStatus::Protected,
                            codes::PROTECTED_BRANCH,
                            preview,
                        )
                    } else {
                        failed(
                            &shown,
                            PushUrlStatus::Rejected,
                            codes::PUSH_REJECTED,
                            preview,
                        )
                    }
                }
                Some((_, flags)) => GitPushUrlResult {
                    url: shown.clone(),
                    ok: true,
                    status: if !flags.is_empty() && flags.iter().all(|f| *f == pc::FLAG_UP_TO_DATE)
                    {
                        PushUrlStatus::UpToDate
                    } else {
                        PushUrlStatus::Pushed
                    },
                    code: None,
                    message: String::new(),
                },
                None if success => GitPushUrlResult {
                    url: shown.clone(),
                    ok: true,
                    status: PushUrlStatus::Pushed,
                    code: None,
                    message: String::new(),
                },
                None => whole_failure(&shown, out),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn out(code: i32, stdout: &str, stderr: &str) -> GitOutput {
        GitOutput {
            exit_code: Some(code),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    #[test]
    fn one_url_ok_one_unreachable() {
        let urls = vec![
            "git@gitlab.example.com:team/app.git".to_string(),
            "https://tok:x@github.com/alice/app.git".to_string(),
        ];
        let stdout = "To gitlab.example.com:team/app.git\n \trefs/heads/main:refs/heads/main\t1a..2b\nDone\n";
        let stderr = "fatal: unable to access 'https://github.com/alice/app.git/': Could not resolve host: github.com";
        let results = per_url_results(&urls, &out(128, stdout, stderr));
        assert!(results[0].ok, "{:?}", results[0]);
        assert!(!results[1].ok);
        assert_eq!(results[1].code.as_deref(), Some(codes::NETWORK));
        assert!(!results[1].url.contains("tok"));
    }

    #[test]
    fn rejected_and_protected_are_distinguished() {
        let urls = vec!["https://github.com/a/b.git".to_string()];
        let stdout = "To https://github.com/a/b.git\n!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)\nDone\n";
        let rejected = per_url_results(&urls, &out(1, stdout, "error: failed to push some refs"));
        assert_eq!(rejected[0].status, PushUrlStatus::Rejected);
        let protected = per_url_results(
            &urls,
            &out(
                1,
                stdout,
                "remote: error: GH006: Protected branch update failed for refs/heads/main.",
            ),
        );
        assert_eq!(protected[0].status, PushUrlStatus::Protected);
        assert_eq!(protected[0].code.as_deref(), Some(codes::PROTECTED_BRANCH));
    }

    #[test]
    fn up_to_date_is_ok() {
        let urls = vec!["https://gitee.com/a/b.git".to_string()];
        let stdout = "To https://gitee.com/a/b.git\n=\trefs/heads/main:refs/heads/main\t[up to date]\nDone\n";
        let results = per_url_results(&urls, &out(0, stdout, ""));
        assert_eq!(results[0].status, PushUrlStatus::UpToDate);
    }
}
