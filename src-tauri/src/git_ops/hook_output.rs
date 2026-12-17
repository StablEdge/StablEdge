//! 提交 / 合并提交的失败分类与钩子输出：识别「没有改动」「缺身份」「有未合并文件」，
//! 仓库配了钩子时把失败归为钩子失败（缺命令时单独提示是环境问题），并回传去颜色、限长的输出末尾。

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::{GitOutput, DEFAULT_TIMEOUT};

use super::auth_env::{combined_lower, has_any, RepoCtx};
use super::commit_constants as cc;
use super::sync_constants as sc;
use super::{codes, constants as c, identity};

/// 仓库是否配了会影响提交的钩子（尊重 `core.hooksPath`）。
pub(super) async fn hooks_present(ctx: &RepoCtx) -> bool {
    let custom = ctx
        .run(
            &[c::ARG_CONFIG, c::ARG_GET, cc::CFG_HOOKS_PATH],
            DEFAULT_TIMEOUT,
            codes::COMMIT_FAILED,
            c::ARG_CONFIG,
        )
        .await
        .ok()
        .filter(|out| out.exit_code == Some(0))
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|dir| !dir.is_empty());
    let dir = match custom {
        Some(dir) => ctx.root.join(dir),
        None => {
            let args = [sc::ARG_REV_PARSE, cc::ARG_GIT_PATH, cc::HOOKS_DIR];
            match ctx
                .run(
                    &args,
                    DEFAULT_TIMEOUT,
                    codes::COMMIT_FAILED,
                    sc::ARG_REV_PARSE,
                )
                .await
            {
                Ok(out) if out.exit_code == Some(0) => {
                    ctx.root.join(String::from_utf8_lossy(&out.stdout).trim())
                }
                _ => return false,
            }
        }
    };
    cc::HOOK_NAMES.iter().any(|name| dir.join(name).is_file())
}

/// 去掉终端颜色控制序列（`ESC [ ... <字母>`）。
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == cc::ANSI_ESCAPE && chars.peek() == Some(&cc::ANSI_CSI_OPEN) {
            chars.next();
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

/// 钩子 / 命令输出的末尾（stdout + stderr，去颜色，限长）。
pub(super) fn output_tail(out: &GitOutput, max_chars: usize) -> String {
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push('\n');
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    let clean = strip_ansi(text.trim());
    let count = clean.chars().count();
    clean
        .chars()
        .skip(count.saturating_sub(max_chars))
        .collect()
}

/// 提交 / 合并提交失败分类。
pub(super) fn classify_commit_failure(out: &GitOutput, hooks: bool) -> GitStatusError {
    let text = combined_lower(out);
    let tail = output_tail(out, cc::HOOK_OUTPUT_TAIL_CHARS);
    if has_any(&text, cc::MARK_NOTHING_TO_COMMIT) {
        return GitStatusError::new(codes::NOTHING_TO_COMMIT, tail);
    }
    if has_any(&text, cc::MARK_IDENTITY) {
        return identity::missing_identity(tail);
    }
    if has_any(&text, cc::MARK_UNMERGED) {
        return GitStatusError::new(codes::OPERATION_IN_PROGRESS, tail);
    }
    if hooks {
        let code = if has_any(&text, cc::MARK_COMMAND_MISSING) {
            codes::HOOK_COMMAND_MISSING
        } else {
            codes::HOOK_FAILED
        };
        return GitStatusError::new(code, tail);
    }
    GitStatusError::new(codes::COMMIT_FAILED, tail)
}
