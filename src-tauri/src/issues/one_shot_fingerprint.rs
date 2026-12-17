//! 一次性放行（[`super::one_shot`]）的动作原文：截断标记与指纹（Q196）。
//!
//! gate 写进 `escalation_detail` 与审计的动作原文有长度上限。原文超长时只能截断，截断后的那段
//! 不能代表整条动作：两条前缀相同、后面不同的命令会落到同一个指纹上，批准卡上本人也只看得到前缀。
//! 所以截断在 gate 写入**之前**做（[`clip_detail`]），截断时在末尾打上 [`DETAIL_TRUNCATED_MARK`]；
//! 发放与认放行只认这个标记（[`is_truncated`]），不看长度去猜。带标记的原文不发放、不认一次性放行。
//!
//! 不加 schema：标记跟着 `escalation_detail` 一起落库，批准时能直接查出来。
//! 原文本身恰好以标记结尾时也按截断处理——只会多拦（转「等我审」），不会多放。

use super::gate::DETAIL_MAX_CHARS;
use super::push_guard::constants::{AUDIT_COMMAND_MAX_CHARS, AUDIT_DETAIL_PREFIX};
use sha2::{Digest, Sha256};

/// 截断标记：截断后的原文以它结尾。含不可见的 U+2060（WORD JOINER），手敲的命令里不会出现。
pub const DETAIL_TRUNCATED_MARK: &str = "\u{2060}…[truncated]";

/// `raw` 不超过 `max` 个字符时原样返回；超过时截成 `max` 个字符，最后一段换成截断标记。
fn clip_to(raw: &str, max: usize) -> String {
    if raw.chars().count() <= max {
        return raw.to_owned();
    }
    let keep = max.saturating_sub(DETAIL_TRUNCATED_MARK.chars().count());
    let head: String = raw.chars().take(keep).collect();
    format!("{head}{DETAIL_TRUNCATED_MARK}")
}

/// gate 记下的动作原文：命令全文、`<渠道>: <目标>`、`sandbox merge: <目标>` 等。
///
/// 不超过 [`DETAIL_MAX_CHARS`] 时原样；超过时截成 [`DETAIL_MAX_CHARS`] 个字符并以截断标记结尾。
/// 执行层的 `exec-layer push blocked: <命令>` 只按命令部分（[`AUDIT_COMMAND_MAX_CHARS`]）计长度。
/// 对已经处理过的原文再调一次结果不变。
pub fn clip_detail(raw: &str) -> String {
    match raw.strip_prefix(AUDIT_DETAIL_PREFIX) {
        Some(command) => format!(
            "{AUDIT_DETAIL_PREFIX}{}",
            clip_to(command, AUDIT_COMMAND_MAX_CHARS)
        ),
        None => clip_to(raw, DETAIL_MAX_CHARS),
    }
}

/// 动作原文是否被截断过（以 [`DETAIL_TRUNCATED_MARK`] 结尾）。一次性放行的发放
/// （[`super::one_shot::grant`]）、认领（[`super::one_shot::admits`]）与交给执行层的
/// [`super::one_shot::ExecPass`] 都只认它：截断过的一律不放行。
pub fn is_truncated(detail: &str) -> bool {
    detail.ends_with(DETAIL_TRUNCATED_MARK)
}

/// 被拦动作的指纹：归一化后的原文取 sha256，十六进制。
///
/// 参与的只有动作原文（[`clip_detail`] 之后、gate 写进 `escalation_detail` 的那段），归一化两步：
/// 1. 去掉执行层审计前缀 `exec-layer push blocked: `，执行层与命令分档对同一条命令得到同一指纹；
/// 2. 首尾空白去掉，中间连续空白折成一个空格。
///
/// 原文是全文（截断过的不发放、不认放行），参数、远端、分支、渠道与目标改一个指纹就变；
/// 任务 id 与档位不进指纹，由 `admits` 另比。
pub fn fingerprint(detail: &str) -> String {
    let raw = detail.strip_prefix(AUDIT_DETAIL_PREFIX).unwrap_or(detail);
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    format!("{:x}", Sha256::digest(normalized.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_normalizes_whitespace_and_exec_prefix() {
        let plain = fingerprint("git push origin main");
        assert_eq!(fingerprint("  git  push\torigin\nmain "), plain);
        let exec = format!("{AUDIT_DETAIL_PREFIX}git push origin main");
        assert_eq!(fingerprint(&exec), plain);
        assert_ne!(fingerprint("git push origin dev"), plain);
        assert_ne!(fingerprint("git push --force origin main"), plain);
    }

    #[test]
    fn clip_marks_only_over_limit_and_is_idempotent() {
        let exact = "a".repeat(DETAIL_MAX_CHARS);
        assert_eq!(clip_detail(&exact), exact);
        assert!(!is_truncated(&clip_detail(&exact)));
        let over = "a".repeat(DETAIL_MAX_CHARS + 1);
        let clipped = clip_detail(&over);
        assert!(is_truncated(&clipped));
        assert_eq!(clipped.chars().count(), DETAIL_MAX_CHARS);
        assert_eq!(clip_detail(&clipped), clipped);
    }

    #[test]
    fn exec_prefix_is_not_counted() {
        let command = "c".repeat(AUDIT_COMMAND_MAX_CHARS);
        let exec = format!("{AUDIT_DETAIL_PREFIX}{command}");
        assert_eq!(clip_detail(&exec), exec);
        let long = format!("{exec}c");
        let clipped = clip_detail(&long);
        assert!(clipped.starts_with(AUDIT_DETAIL_PREFIX));
        assert!(is_truncated(&clipped));
        assert_eq!(clip_detail(&clipped), clipped);
    }
}
