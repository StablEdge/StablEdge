//! `probe` 子命令：报告这台机器上沙箱能不能用；不能用时卡在哪一步。
//!
//! 宿主在运行任何目标程序之前调它，按结果决定功能开关和给用户看的修复指引
//! （文案由宿主出，这里只给原因码和事实）。它不接受任何参数。
//!
//! # 输出契约（只增不改）
//!
//! stdout 每行一项 `键=值`，值里没有换行。宿主必须忽略不认识的键。
//!
//! | 键 | 值 |
//! |---|---|
//! | `probe_version` | 本格式的版本，现在是 1 |
//! | `launcher_version` | 启动器版本 |
//! | `proto` | 命令行契约的代数，见 [`LAUNCHER_PROTO`]。没有这一行的启动器算 0 |
//! | `usable` | `yes` / `no` |
//! | `reason` | `OK`，或下面「原因码」之一 |
//! | `landlock_abi` | 内核支持的 Landlock 代数，0 表示不可用 |
//! | `bwrap_state` | `ok` / `missing` / `untrusted` |
//! | `bwrap_path` | 找到的 bubblewrap 路径，没找到为空 |
//! | `bwrap_version` | 例如 `0.9.0`，取不到为空 |
//! | `bwrap_setuid` | `yes` / `no` |
//! | `apparmor_restrict_userns` | 同名 sysctl 的值，没有这个 sysctl 为 `absent` |
//! | `apparmor_label` | 本进程的 AppArmor 标签，读不到（包括系统没启用 AppArmor）为 `absent` |
//! | `max_user_namespaces` | `user.max_user_namespaces` 的值或 `absent` |
//! | `unprivileged_userns_clone` | `kernel.unprivileged_userns_clone` 的值或 `absent` |
//! | `selftest` | `ok` / `failed` / `skipped` |
//! | `detail` | 给人看的一行补充说明，可能为空 |
//!
//! 退出码：0 表示可用，1 表示不可用（报告照样完整输出），125 表示探测本身没跑成
//! （参数错误，或要自检时取不到自身路径），此时 stdout 没有报告，stderr 有一行
//! `stabledge-sandbox: SBX_<码>: …`。宿主应同时满足「退出码 0」和「`usable=yes`」才算可用。
//!
//! 报告是启动器自己写的，这时还没有运行任何目标程序，所以它可以用来决定功能开关
//! （和 `run` 运行中的错误码不同，见 error.rs 的「使用限制」）。但结论只有「用沙箱」和
//! 「这项功能不可用」两种，不得据此改用不带沙箱的方式运行。
//!
//! # 原因码
//!
//! - `SBX_LANDLOCK_UNAVAILABLE`：内核不支持或没启用 Landlock。
//! - `SBX_BWRAP_NOT_FOUND`、`SBX_BWRAP_UNTRUSTED`、`SBX_BWRAP_VERSION_UNKNOWN`：含义同 `run`
//!   的同名错误码。
//! - `SBX_USERNS_DISABLED`：系统禁用了非特权 user namespace。
//! - `SBX_USERNS_APPARMOR`：AppArmor 限制了非特权 user namespace，而启动器没有被
//!   单独放行（没装本软件的 AppArmor 配置，或启动器不在登记的路径上）。
//! - `SBX_SELFTEST_FAILED`：自检没过，原因不属于以上几种，看 `detail`。
//!
//! # 自检
//!
//! Landlock 和 bubblewrap 都在时，真的用 `run` 在沙箱里执行一次「启动器自身
//! --version」。只看 sysctl 和版本号判断不出沙箱到底建不建得起来，跑一次才算数。
//! 自检没有超时，宿主调 `probe` 时要自己设超时（宿主结束 `probe` 进程后，自检的沙箱
//! 靠 bwrap 的 `--die-with-parent` 跟着结束）。

use std::convert::Infallible;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::io::Write as _;

use crate::bwrap_features::BwrapFeatures;
use crate::error::SbxError;
use crate::probe_sys;

/// 输出格式的版本。只在出现宿主无法靠「忽略不认识的键」兼容的变化时才加。
pub const PROBE_VERSION: u32 = 1;
/// 命令行契约的代数：宿主会依赖的参数或语义每加一样，这个数加一。宿主里写着它至少要几，
/// 低于要求就判沙箱不可用，不逐次去试（旧启动器不认新参数时，自检照样能过，而每次调用都
/// 失败）。只增不减；已有参数不删、不改意思，所以数比宿主认识的高时宿主照常用。
/// 每一代加了什么，列在 `src-tauri/src/security/sandbox/NOTES.md` 的「启动器契约代数」表里，
/// 改这个数时那张表和宿主的 `linux_probe.rs` 一起改。
pub const LAUNCHER_PROTO: u32 = 2;
/// 探测跑完、结论是不可用时的退出码。
pub const EXIT_PROBE_UNUSABLE: i32 = 1;

pub const REASON_OK: &str = "OK";
pub const REASON_LANDLOCK: &str = "SBX_LANDLOCK_UNAVAILABLE";
pub const REASON_BWRAP_NOT_FOUND: &str = "SBX_BWRAP_NOT_FOUND";
pub const REASON_BWRAP_UNTRUSTED: &str = "SBX_BWRAP_UNTRUSTED";
pub const REASON_BWRAP_VERSION: &str = "SBX_BWRAP_VERSION_UNKNOWN";
pub const REASON_USERNS_DISABLED: &str = "SBX_USERNS_DISABLED";
pub const REASON_USERNS_APPARMOR: &str = "SBX_USERNS_APPARMOR";
pub const REASON_SELFTEST_FAILED: &str = "SBX_SELFTEST_FAILED";

/// 没有被任何 AppArmor 配置约束的进程的标签。被本软件的配置单独放行时，
/// 标签是「配置名 (unconfined)」，不等于这个值。
pub const APPARMOR_UNCONFINED: &str = "unconfined";
/// 某项事实在这台机器上不存在（没有这个 sysctl、读不到标签）时输出的值。
pub const ABSENT: &str = "absent";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BwrapState {
    Ok,
    Missing,
    Untrusted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelfTest {
    Ok,
    Failed,
    /// 前置条件（Landlock、bubblewrap）不满足，没有跑。
    Skipped,
}

/// 探测到的事实。收集在 probe_sys.rs，判断和输出在这里（纯函数）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    pub landlock_abi: u32,
    pub bwrap_state: BwrapState,
    pub bwrap_path: Option<String>,
    pub bwrap_version: Option<String>,
    pub bwrap_setuid: bool,
    /// 按版本和安装方式得出的可用选项。bwrap 不可信（没执行它）、取不到版本或版本号看不懂
    /// 时为 `None`。
    pub bwrap_features: Option<BwrapFeatures>,
    pub apparmor_restrict_userns: Option<u64>,
    pub apparmor_label: Option<String>,
    pub max_user_namespaces: Option<u64>,
    pub unprivileged_userns_clone: Option<u64>,
    pub selftest: SelfTest,
    pub detail: String,
}

/// 自检的前置条件：两样都在才值得跑。
pub fn should_selftest(facts: &Facts) -> bool {
    facts.landlock_abi > 0 && facts.bwrap_state == BwrapState::Ok
}

/// 系统层面禁用了非特权 user namespace。setuid 安装的 bwrap 不受
/// `unprivileged_userns_clone` 影响，所以那一项只在 bwrap 不是 setuid 时算数。
fn userns_disabled(facts: &Facts) -> bool {
    facts.max_user_namespaces == Some(0)
        || (facts.unprivileged_userns_clone == Some(0) && !facts.bwrap_setuid)
}

/// AppArmor 限制了非特权 user namespace，而本进程没有被任何配置单独放行。
/// 标签读不到时也按没有放行算：限制开着，自检又确实失败了。
///
/// bwrap 是 setuid 安装时不算：它建 user namespace 时是特权身份，这条限制只管非特权
/// 进程（这是推断，没有核对内核源码，也没有在这样的机器上验过）。那时宁可报笼统的
/// `SBX_SELFTEST_FAILED`，也不给出一条可能不对的修复指引。
fn apparmor_blocks_userns(facts: &Facts) -> bool {
    let allowed = facts
        .apparmor_label
        .as_deref()
        .is_some_and(|label| label != APPARMOR_UNCONFINED);
    facts.apparmor_restrict_userns == Some(1) && !allowed && !facts.bwrap_setuid
}

/// 由事实得出原因码。只有自检真的通过才是 `OK`：其余事实只用来解释失败，
/// 不用来推断「应该能用」。
pub fn decide(facts: &Facts) -> &'static str {
    if facts.landlock_abi == 0 {
        return REASON_LANDLOCK;
    }
    match facts.bwrap_state {
        BwrapState::Missing => return REASON_BWRAP_NOT_FOUND,
        BwrapState::Untrusted => return REASON_BWRAP_UNTRUSTED,
        BwrapState::Ok => {}
    }
    if facts.selftest == SelfTest::Ok {
        return REASON_OK;
    }
    // 取不到版本时 `run` 在建沙箱之前就失败了，后面几项都解释不了这次失败。
    if facts.bwrap_features.is_none() {
        return REASON_BWRAP_VERSION;
    }
    // 先看系统层面的禁用：那种情况下装了 AppArmor 配置也没用。
    if userns_disabled(facts) {
        return REASON_USERNS_DISABLED;
    }
    if apparmor_blocks_userns(facts) {
        return REASON_USERNS_APPARMOR;
    }
    REASON_SELFTEST_FAILED
}

fn yes_no(value: bool) -> &'static str {
    if value {
        "yes"
    } else {
        "no"
    }
}

fn number_or_absent(value: Option<u64>) -> String {
    value.map_or_else(|| ABSENT.to_string(), |n| n.to_string())
}

/// 按契约拼出报告。值里的换行换成空格，保证一行一项。
pub fn render(facts: &Facts, reason: &str) -> String {
    let bwrap_state = match facts.bwrap_state {
        BwrapState::Ok => "ok",
        BwrapState::Missing => "missing",
        BwrapState::Untrusted => "untrusted",
    };
    let selftest = match facts.selftest {
        SelfTest::Ok => "ok",
        SelfTest::Failed => "failed",
        SelfTest::Skipped => "skipped",
    };
    let items: [(&str, String); 16] = [
        ("probe_version", PROBE_VERSION.to_string()),
        ("launcher_version", env!("CARGO_PKG_VERSION").to_string()),
        ("proto", LAUNCHER_PROTO.to_string()),
        ("usable", yes_no(reason == REASON_OK).to_string()),
        ("reason", reason.to_string()),
        ("landlock_abi", facts.landlock_abi.to_string()),
        ("bwrap_state", bwrap_state.to_string()),
        ("bwrap_path", facts.bwrap_path.clone().unwrap_or_default()),
        (
            "bwrap_version",
            facts.bwrap_version.clone().unwrap_or_default(),
        ),
        ("bwrap_setuid", yes_no(facts.bwrap_setuid).to_string()),
        (
            "apparmor_restrict_userns",
            number_or_absent(facts.apparmor_restrict_userns),
        ),
        (
            "apparmor_label",
            facts
                .apparmor_label
                .clone()
                .unwrap_or_else(|| ABSENT.to_string()),
        ),
        (
            "max_user_namespaces",
            number_or_absent(facts.max_user_namespaces),
        ),
        (
            "unprivileged_userns_clone",
            number_or_absent(facts.unprivileged_userns_clone),
        ),
        ("selftest", selftest.to_string()),
        ("detail", facts.detail.clone()),
    ];
    let mut out = String::new();
    for (key, value) in items {
        // 往 String 里写不会失败。
        let _ = writeln!(out, "{key}={}", value.replace(['\n', '\r'], " "));
    }
    out
}

/// `probe` 子命令：输出报告后自己退出，所以返回类型里只有错误。
pub fn run_probe(rest: Vec<OsString>) -> Result<Infallible, SbxError> {
    if !rest.is_empty() {
        return Err(SbxError::ArgsInvalid("probe 不接受任何参数".to_string()));
    }
    let facts = probe_sys::gather()?;
    let reason = decide(&facts);
    let report = render(&facts, reason);
    // 不用 println!：写失败时它会 panic（原因同 error.rs 的 report_and_exit）。
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(report.as_bytes());
    let _ = stdout.flush();
    let code = if reason == REASON_OK {
        0
    } else {
        EXIT_PROBE_UNUSABLE
    };
    std::process::exit(code)
}

#[cfg(test)]
#[path = "probe_test_support.rs"]
mod test_support;

#[cfg(test)]
#[path = "probe_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "probe_report_tests.rs"]
mod report_tests;
