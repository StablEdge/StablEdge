//! 这台机器是不是做过整套沙箱安全测试的系统。
//!
//! 只用来在界面上标「此系统未经验证」，**不决定沙箱开不开**：开不开只看启动器的 `probe`
//! （`linux_probe.rs`）。没验证过的系统上探测过了照样用沙箱，探测没过照样不可用。
//!
//! 判断放在宿主、不放启动器：名单会随发版变，启动器的输出契约只增不改，不该跟着名单动。
//!
//! 一个系统要同时满足两个条件才进名单：
//! 1. 产品把它定为对外写「已验证」的系统。这是对用户的承诺，不由测试结果单方面决定：测试全过、
//!    但只定为「应当可用」的系统不进。
//! 2. 在这个系统上实际跑过整套沙箱安全测试并且全过：启动器自检报可用，甲组、乙组用例全过。
//!
//! 每个系统测了什么、没测什么，记在 docs/Linux沙箱已验证系统.md。改名单必须同时改那份文档和
//! `linux_os_release_tests.rs` 里钉住名单的用例，三处在同一笔提交里。
//!
//! 衍生发行版（`ID` 不同、只在 `ID_LIKE` 里提到上游）不算：它们的内核参数和安全模块配置可能和
//! 上游不一样。

use std::path::Path;

use super::status::SandboxSystemSupport;

/// 按 os-release(5)：先读 `/etc/os-release`，没有再读 `/usr/lib/os-release`。
const OS_RELEASE_PATHS: [&str; 2] = ["/etc/os-release", "/usr/lib/os-release"];
/// 读 os-release 的字节上限。正常只有几百字节；超了就当读不到，不把任意大的文件读进内存。
const OS_RELEASE_MAX_BYTES: u64 = 64 * 1024;
const KEY_ID: &str = "ID";
const KEY_VERSION_ID: &str = "VERSION_ID";
const KEY_VALUE_SEPARATOR: char = '=';
const COMMENT_PREFIX: char = '#';
const QUOTES: [char; 2] = ['"', '\''];

/// 跑过整套沙箱安全测试的系统：os-release 的 `ID` 和 `VERSION_ID`，两项都要完全相同。
struct VerifiedSystem {
    id: &'static str,
    version_id: &'static str,
}

const VERIFIED_SYSTEMS: &[VerifiedSystem] = &[
    VerifiedSystem {
        id: "ubuntu",
        version_id: "24.04",
    },
    VerifiedSystem {
        id: "fedora",
        version_id: "44",
    },
];

/// os-release 里用到的两项。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct OsRelease<'a> {
    pub id: Option<&'a str>,
    pub version_id: Option<&'a str>,
}

/// 去掉值两头成对的引号。不处理引号里的转义：名单里的值都不含需要转义的字符，带转义的值
/// 本来就对不上。
fn unquote(value: &str) -> &str {
    QUOTES
        .iter()
        .find_map(|quote| value.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(value)
}

pub(super) fn parse_os_release(text: &str) -> OsRelease<'_> {
    let mut parsed = OsRelease::default();
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with(COMMENT_PREFIX) {
            continue;
        }
        let Some((key, value)) = line.split_once(KEY_VALUE_SEPARATOR) else {
            continue;
        };
        let value = unquote(value.trim());
        // 同一个键出现多次时以后面的为准，和 shell 读这个文件的结果一致。
        match key {
            KEY_ID => parsed.id = Some(value),
            KEY_VERSION_ID => parsed.version_id = Some(value),
            _ => {}
        }
    }
    parsed
}

/// 按 os-release 的内容判断。读不到文件（`None`）算未验证。
pub(super) fn classify(os_release: Option<&str>) -> SandboxSystemSupport {
    let parsed = os_release.map(parse_os_release).unwrap_or_default();
    let is_listed = |system: &VerifiedSystem| {
        parsed.id == Some(system.id) && parsed.version_id == Some(system.version_id)
    };
    if VERIFIED_SYSTEMS.iter().any(is_listed) {
        SandboxSystemSupport::Verified
    } else {
        SandboxSystemSupport::Unverified
    }
}

/// 读一个不大的文本文件；不存在、读不了、超过上限、不是 UTF-8 都返回 `None`。
pub(super) fn read_small_text(path: &Path, max_bytes: u64) -> Option<String> {
    use std::io::Read;

    let file = std::fs::File::open(path).ok()?;
    let mut text = String::new();
    // 多读一个字节，用来分清「正好到上限」和「超了上限」。
    let mut limited = file.take(max_bytes.saturating_add(1));
    limited.read_to_string(&mut text).ok()?;
    let within_limit = u64::try_from(text.len()).ok()? <= max_bytes;
    within_limit.then_some(text)
}

pub(super) fn detect() -> SandboxSystemSupport {
    let text = OS_RELEASE_PATHS
        .iter()
        .find_map(|path| read_small_text(Path::new(path), OS_RELEASE_MAX_BYTES));
    classify(text.as_deref())
}

#[cfg(test)]
#[path = "linux_os_release_tests.rs"]
mod tests;
