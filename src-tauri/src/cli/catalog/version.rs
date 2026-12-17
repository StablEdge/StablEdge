//! 版本：从 `--version` 输出里取 `x.y.z`，判断是否落在目录条目的 `supported` 范围里（§2.3 第 4 步）。
//!
//! 范围只认空格分隔的 `>=x.y.z` 与 `<x.y.z`，两者至少一个；预发布后缀不参与比较。

use super::constants::{
    EXACT_VERSION_PATTERN, RANGE_AT_LEAST, RANGE_BELOW, VERSION_IN_TEXT_PATTERN,
};
use regex::Regex;
use std::sync::LazyLock;

/// 主 / 次 / 修订号。
pub type Triple = (u64, u64, u64);

static VERSION_IN_TEXT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(VERSION_IN_TEXT_PATTERN).expect("version pattern compiles"));
static EXACT_VERSION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(EXACT_VERSION_PATTERN).expect("exact version pattern compiles"));

/// 支持范围：下限（含）与上限（不含），都可省略但不能都省。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Supported {
    pub at_least: Option<Triple>,
    pub below: Option<Triple>,
}

impl Supported {
    pub fn contains(&self, version: Triple) -> bool {
        self.at_least.is_none_or(|min| version >= min) && self.below.is_none_or(|max| version < max)
    }
}

fn triple(text: &str) -> Option<Triple> {
    let core = text.split(['-', '+']).next()?;
    let mut parts = core.split('.').map(str::parse::<u64>);
    let triple = (
        parts.next()?.ok()?,
        parts.next()?.ok()?,
        parts.next()?.ok()?,
    );
    parts.next().is_none().then_some(triple)
}

/// 目录里写的精确版本（`x.y.z[-pre]`，不接受 `latest`、范围或前导 `v`）。
pub fn is_exact(version: &str) -> bool {
    EXACT_VERSION.is_match(version)
}

/// 解析 `>=a.b.c <d.e.f`；写法不对返回 None（目录校验会拒绝）。
pub fn parse_supported(range: &str) -> Option<Supported> {
    let mut supported = Supported {
        at_least: None,
        below: None,
    };
    for token in range.split_whitespace() {
        if let Some(rest) = token.strip_prefix(RANGE_AT_LEAST) {
            supported.at_least = Some(triple(rest)?);
        } else if let Some(rest) = token.strip_prefix(RANGE_BELOW) {
            supported.below = Some(triple(rest)?);
        } else {
            return None;
        }
    }
    let bounded = supported.at_least.is_some() || supported.below.is_some();
    let ordered = match (supported.at_least, supported.below) {
        (Some(min), Some(max)) => min < max,
        _ => true,
    };
    (bounded && ordered).then_some(supported)
}

/// `--version` 输出（如 `glab version 1.57.0 (2025-01-01)`、`v1.0.69`）里第一个 `x.y.z`。
pub fn extract(text: &str) -> Option<Triple> {
    let found = VERSION_IN_TEXT.find(text)?;
    triple(found.as_str())
}

/// 检测到的版本行是否在支持范围里；取不到版本、范围写错都算不支持。
pub fn is_supported(version_line: Option<&str>, range: &str) -> bool {
    let found = version_line.and_then(extract);
    let supported = parse_supported(range);
    found
        .zip(supported)
        .is_some_and(|(version, supported)| supported.contains(version))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_the_first_semver_from_version_output() {
        assert_eq!(
            extract("glab version 1.57.0 (2025-01-01)"),
            Some((1, 57, 0))
        );
        assert_eq!(extract("v1.0.69"), Some((1, 0, 69)));
        assert_eq!(extract("lark-cli 1.0.100-beta.1"), Some((1, 0, 100)));
        assert_eq!(extract("no version here 1.2"), None);
        assert_eq!(extract(""), None);
    }

    #[test]
    fn parses_ranges_and_checks_membership() {
        let range = parse_supported(">=1.0.100 <1.1.0").expect("range");
        assert!(range.contains((1, 0, 100)));
        assert!(range.contains((1, 0, 999)));
        assert!(!range.contains((1, 0, 99)));
        assert!(!range.contains((1, 1, 0)));
        assert!(parse_supported(">=2.0.0").is_some());
        assert!(parse_supported("<2.0.0").is_some());
        for bad in [
            "",
            "latest",
            "^1.0.0",
            ">=1.0",
            ">=2.0.0 <1.0.0",
            "1.0.0",
            ">=1.0.0 ~2",
        ] {
            assert!(parse_supported(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn exact_versions_only() {
        for ok in ["1.0.100", "1.0.69", "0.1.0-rc.1"] {
            assert!(is_exact(ok), "{ok}");
        }
        for bad in [
            "latest", "v1.0.0", "1.0", "^1.0.0", ">=1.0.0", "-1.0.0", "01.0.0", "",
        ] {
            assert!(!is_exact(bad), "{bad:?}");
        }
    }

    #[test]
    fn unknown_or_out_of_range_versions_are_unsupported() {
        assert!(is_supported(
            Some("lark-cli version 1.0.100"),
            ">=1.0.100 <1.1.0"
        ));
        assert!(!is_supported(
            Some("lark-cli version 1.1.0"),
            ">=1.0.100 <1.1.0"
        ));
        assert!(!is_supported(Some("garbled"), ">=1.0.100 <1.1.0"));
        assert!(!is_supported(None, ">=1.0.100 <1.1.0"));
        assert!(!is_supported(Some("1.0.100"), "bad range"));
    }
}
