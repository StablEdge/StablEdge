//! 版本格式校验和比较。纯函数：不读文件、不调外部程序，见到任何空白都拒。
//!
//! Fedora 上 dnf 不拦降级（装更低版本的本地包会直接降级，退出码 0），这里的比较是
//! 唯一一道闸；deb 上再用 `dpkg --compare-versions` 核一遍（在 package.rs）。
//!
//! 规则是【冻结】的（原因见 constants.rs 文件头）：
//! - 版本号正好三段 ASCII 十进制数字，用点隔开，每段不带前导零（单个 0 可以），最多 9 位；
//! - 修订号是 1～2147483647 的整数，不带前导零；
//! - deb 写成 `版本号-修订号`；已装的允许没有 `-修订号`，当作修订 0，要装的必须带；
//! - rpm 的版本号取 VERSION，修订号取 RELEASE，RELEASE 必须是纯数字。
//!
//! 不认预发布后缀、epoch、`+`、`~`。先按数字比三段版本号，相同再比修订号，必须严格更大。
//!
//! 用例在 `tests/version-cases.txt`，打包脚本的单测读的是同一份；改规则先改那份文件。
//! 查询工具输出末尾的换行由调用方（package.rs）去掉，不在这里处理。

use crate::constants::{
    REVISION_ABSENT, REVISION_MAX, REVISION_MAX_DIGITS, REVISION_MIN, REVISION_SEPARATOR,
    SEGMENT_MAX_DIGITS, SEGMENT_SEPARATOR, VERSION_SEGMENTS,
};

/// 多位数不能以它开头（前导零）。
const LEADING_ZERO: u8 = b'0';

/// 校验过的版本。字段顺序就是比较顺序：先三段版本号，再修订号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct PkgVersion {
    segments: [u32; VERSION_SEGMENTS],
    revision: u32,
}

/// deb 写法里没有 `-修订号` 时怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevisionRule {
    /// 要装的包：必须带。
    Required,
    /// 已装的包：没有就当作修订 0。
    OptionalAsZero,
}

/// 比较的结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// 要装的严格更高，可以装。
    Newer,
    /// 相同或更低。
    NotNewer,
    /// 要装的版本不合格式。
    BadCandidate,
    /// 已装的版本认不出。两边都不合格式时报这个（先看已装的）。
    BadInstalled,
}

/// 不带前导零的 ASCII 十进制数字串。只认 `0`～`9`：全角数字、别的文字里的数字、
/// 正负号、空白都不算。
fn parse_plain_number(text: &str, max_digits: usize) -> Option<u64> {
    let bytes = text.as_bytes();
    if bytes.is_empty() || bytes.len() > max_digits {
        return None;
    }
    if !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    if bytes.len() > 1 && bytes.first() == Some(&LEADING_ZERO) {
        return None;
    }
    text.parse::<u64>().ok()
}

fn parse_segments(text: &str) -> Option<[u32; VERSION_SEGMENTS]> {
    let mut segments = [0u32; VERSION_SEGMENTS];
    let mut count = 0usize;
    for piece in text.split(SEGMENT_SEPARATOR) {
        // 多于三段时这里取不到位置，直接拒。
        let slot = segments.get_mut(count)?;
        *slot = u32::try_from(parse_plain_number(piece, SEGMENT_MAX_DIGITS)?).ok()?;
        count += 1;
    }
    (count == VERSION_SEGMENTS).then_some(segments)
}

fn parse_revision(text: &str) -> Option<u32> {
    let value = parse_plain_number(text, REVISION_MAX_DIGITS)?;
    if !(REVISION_MIN..=REVISION_MAX).contains(&value) {
        return None;
    }
    u32::try_from(value).ok()
}

/// 按 deb 的写法解析：`0.4.5-2`。只在第一个 `-` 处分开，后半段必须整个是修订号，
/// 所以 `0.4.5--2`、`0.4.5-2-3`、`0.4.5-beta.1-2` 都过不了。
pub fn parse_deb(text: &str, rule: RevisionRule) -> Option<PkgVersion> {
    match text.split_once(REVISION_SEPARATOR) {
        Some((version, revision)) => Some(PkgVersion {
            segments: parse_segments(version)?,
            revision: parse_revision(revision)?,
        }),
        None => match rule {
            RevisionRule::Required => None,
            RevisionRule::OptionalAsZero => Some(PkgVersion {
                segments: parse_segments(text)?,
                revision: REVISION_ABSENT,
            }),
        },
    }
}

/// 按 rpm 的写法解析：VERSION 和 RELEASE 两个字段。rpm 的包总有 RELEASE，所以已装的和
/// 要装的用同一条规则；`2.fc44` 这类带发行版后缀的认不出。
pub fn parse_rpm(version: &str, release: &str) -> Option<PkgVersion> {
    Some(PkgVersion {
        segments: parse_segments(version)?,
        revision: parse_revision(release)?,
    })
}

/// 比较两个解析结果。`None` 表示那一边不合格式。
pub fn judge(installed: Option<PkgVersion>, candidate: Option<PkgVersion>) -> Verdict {
    let Some(installed) = installed else {
        return Verdict::BadInstalled;
    };
    let Some(candidate) = candidate else {
        return Verdict::BadCandidate;
    };
    if candidate > installed {
        Verdict::Newer
    } else {
        Verdict::NotNewer
    }
}

/// deb：已装的版本字符串和要装的版本字符串。
pub fn judge_deb(installed: &str, candidate: &str) -> Verdict {
    judge(
        parse_deb(installed, RevisionRule::OptionalAsZero),
        parse_deb(candidate, RevisionRule::Required),
    )
}

/// rpm：两边各给 VERSION 和 RELEASE。
pub fn judge_rpm(
    installed_version: &str,
    installed_release: &str,
    candidate_version: &str,
    candidate_release: &str,
) -> Verdict {
    judge(
        parse_rpm(installed_version, installed_release),
        parse_rpm(candidate_version, candidate_release),
    )
}

#[cfg(test)]
#[path = "version_tests.rs"]
mod tests;
