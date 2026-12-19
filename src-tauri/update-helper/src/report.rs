//! 结果类别、退出码，和写给宿主的那一行 JSON。
//!
//! # 契约
//!
//! - 退出码和 `result` 的词只能加，不能改名、改数、改含义。原因：应用开着的时候用户自己
//!   用 apt、dnf 把包升了，这时是旧宿主调新小程序。宿主遇到不认识的码按「其他错误」处理。
//! - 标准输出只有一行：`{"v":1,"code":21,"result":"install_failed","detail":"……"}`。
//!   四个字段固定，手写，不引 JSON 库。
//! - `detail` 只在「没装上」「装到一半」和「包管理器报了错但其实已经装好」时有内容，
//!   是包管理器输出的最后一段；别的情况是空串。
//! - pkexec 自己的退出码（用户取消 126、授权出错 127）和这里的码不重叠。
//!
//! 标准错误上另写一行给人看的原因（固定文字，不含调用方给的任何内容），宿主可以记进日志，
//! 不得拿它做判断。

use std::io::Write;

use crate::constants::{DETAIL_MAX_CHARS, PROGRAM_NAME};

/// 那一行 JSON 的格式版本。
const REPORT_SCHEMA_VERSION: u32 = 1;
/// `detail` 里的换行、回车、制表符换成它，让多行输出读起来还是分开的。
const DETAIL_SPACE: char = ' ';
/// `detail` 里其余的控制字符和非 ASCII 字节换成它。
const DETAIL_PLACEHOLDER: char = '?';
/// JSON 里必须用 `\uXXXX` 转义的字符上界（不含）。
const JSON_CONTROL_LIMIT: u32 = 0x20;

/// 结果类别。数字和词见 [`Outcome::code`]、[`Outcome::result`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// 装好了。
    Ok,
    /// 不是管理员身份、没有 `PKEXEC_UID`、参数不对、文件不是普通文件、不归发起人、太大或为空。
    BadRequest,
    /// 签名不对（含老格式的签名、解不开的签名）。
    BadSignature,
    /// 包的类型、包名、架构、epoch、版本格式不对，或者读不出这些字段。
    BadPackage,
    /// 版本不比已装的高。
    NotNewer,
    /// 查不到已装的包、已装版本认不出、没有 apt-get 或 dnf、管理员目录不合规、小程序里没有
    /// 公钥、换不了文件访问的身份。
    BadSystemState,
    /// 签名用的不是这个小程序认识的密钥（换过更新密钥，而用户跳过了过渡版本）。
    UnknownKey,
    /// 用户自己把包锁住不升（deb 的 `apt-mark hold`）。单列一类，宿主才能告诉用户「先解除锁定」，
    /// 而不是笼统地报系统状态不对。小程序不替用户解除。
    PackageHeld,
    /// 等了很久包管理器仍被占用。
    PkgManagerBusy,
    /// 没装上，旧版还在。
    InstallFailed,
    /// 磁盘不够。
    NoSpace,
    /// 装到一半。
    InstallIncomplete,
    /// 已有一个小程序在跑。
    AlreadyRunning,
}

impl Outcome {
    /// 全部类别，给测试核对「数字不重复、词不重复」用。
    #[cfg(test)]
    pub const ALL: [Outcome; 13] = [
        Outcome::Ok,
        Outcome::BadRequest,
        Outcome::BadSignature,
        Outcome::BadPackage,
        Outcome::NotNewer,
        Outcome::BadSystemState,
        Outcome::UnknownKey,
        Outcome::PackageHeld,
        Outcome::PkgManagerBusy,
        Outcome::InstallFailed,
        Outcome::NoSpace,
        Outcome::InstallIncomplete,
        Outcome::AlreadyRunning,
    ];

    /// 退出码。这张表就是契约，只加不改。
    pub fn code(self) -> i32 {
        match self {
            Outcome::Ok => 0,
            Outcome::BadRequest => 10,
            Outcome::BadSignature => 11,
            Outcome::BadPackage => 12,
            Outcome::NotNewer => 13,
            Outcome::BadSystemState => 14,
            Outcome::UnknownKey => 15,
            Outcome::PackageHeld => 16,
            Outcome::PkgManagerBusy => 20,
            Outcome::InstallFailed => 21,
            Outcome::NoSpace => 22,
            Outcome::InstallIncomplete => 23,
            Outcome::AlreadyRunning => 30,
        }
    }

    /// JSON 里 `result` 的词。只有小写字母和下划线，不需要转义。
    pub fn result(self) -> &'static str {
        match self {
            Outcome::Ok => "ok",
            Outcome::BadRequest => "bad_request",
            Outcome::BadSignature => "bad_signature",
            Outcome::BadPackage => "bad_package",
            Outcome::NotNewer => "not_newer",
            Outcome::BadSystemState => "bad_system_state",
            Outcome::UnknownKey => "unknown_key",
            Outcome::PackageHeld => "package_held",
            Outcome::PkgManagerBusy => "pkg_manager_busy",
            Outcome::InstallFailed => "install_failed",
            Outcome::NoSpace => "no_space",
            Outcome::InstallIncomplete => "install_incomplete",
            Outcome::AlreadyRunning => "already_running",
        }
    }
}

/// 某一步失败：结果类别，加一句给人看的原因。原因是写死的文字，不拼调用方给的内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Failure {
    pub outcome: Outcome,
    pub reason: &'static str,
}

impl Failure {
    pub const fn new(outcome: Outcome, reason: &'static str) -> Self {
        Self { outcome, reason }
    }
}

/// 一次运行的最终结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub outcome: Outcome,
    /// 已经处理过的 `detail`（见 [`sanitize_detail`]），可以是空串。
    pub detail: String,
    /// 写到标准错误的原因，没有就不写。
    pub reason: Option<&'static str>,
}

impl Report {
    /// 不带 `detail` 的成功。
    pub fn success() -> Self {
        Self {
            outcome: Outcome::Ok,
            detail: String::new(),
            reason: None,
        }
    }

    /// 不带 `detail` 的失败。
    pub fn failure(failure: Failure) -> Self {
        Self {
            outcome: failure.outcome,
            detail: String::new(),
            reason: Some(failure.reason),
        }
    }

    /// 带包管理器输出的结果。`raw` 是输出原文，这里负责截断和清洗。
    pub fn with_detail(outcome: Outcome, reason: &'static str, raw: &[u8]) -> Self {
        Self {
            outcome,
            detail: sanitize_detail(raw),
            reason: Some(reason),
        }
    }

    /// 写给宿主的那一行，带结尾的换行。
    pub fn render(&self) -> String {
        format!(
            "{{\"v\":{},\"code\":{},\"result\":\"{}\",\"detail\":\"{}\"}}\n",
            REPORT_SCHEMA_VERSION,
            self.outcome.code(),
            self.outcome.result(),
            escape_json(&self.detail)
        )
    }

    /// 写出结果并退出。写不出去（宿主已经没了）不影响退出码。
    ///
    /// 不用 `println!`：它在写失败时会 panic，而 release 下 panic 是 abort，
    /// 会把约定的退出码变成 SIGABRT。
    pub fn emit_and_exit(&self) -> ! {
        if let Some(reason) = self.reason {
            let line = format!("{PROGRAM_NAME}: {}: {reason}\n", self.outcome.result());
            let mut stderr = std::io::stderr().lock();
            let _ = stderr.write_all(line.as_bytes());
            let _ = stderr.flush();
        }
        let mut stdout = std::io::stdout().lock();
        let _ = stdout.write_all(self.render().as_bytes());
        let _ = stdout.flush();
        std::process::exit(self.outcome.code())
    }
}

/// 把包管理器的输出变成能放进 `detail` 的文字：去掉结尾的空白，只留最后
/// [`DETAIL_MAX_CHARS`] 个字节；换行、回车、制表符换成空格，其余控制字符和非 ASCII
/// 字节换成 `?`。结果里每个字节对应一个 ASCII 字符，所以按字节截就是按字符截。
pub fn sanitize_detail(raw: &[u8]) -> String {
    let end = raw
        .iter()
        .rposition(|byte| !byte.is_ascii_whitespace())
        .map_or(0, |last| last + 1);
    let start = end.saturating_sub(DETAIL_MAX_CHARS);
    raw.get(start..end)
        .unwrap_or_default()
        .iter()
        .map(|&byte| sanitize_byte(byte))
        .collect()
}

fn sanitize_byte(byte: u8) -> char {
    match byte {
        b'\n' | b'\r' | b'\t' => DETAIL_SPACE,
        printable if printable.is_ascii_graphic() || printable == b' ' => char::from(printable),
        _ => DETAIL_PLACEHOLDER,
    }
}

/// JSON 字符串里的转义。只管 JSON 规定必须转义的：双引号、反斜杠、0x20 以下的控制字符。
/// `detail` 清洗过以后其实只会碰到前两种，这里仍按完整规则写，单独测。
pub fn escape_json(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '"' => escaped.push_str("\\\""),
            '\\' => escaped.push_str("\\\\"),
            control if u32::from(control) < JSON_CONTROL_LIMIT => {
                escaped.push_str(&format!("\\u{:04x}", u32::from(control)));
            }
            other => escaped.push(other),
        }
    }
    escaped
}

#[cfg(test)]
#[path = "report_tests.rs"]
mod tests;
