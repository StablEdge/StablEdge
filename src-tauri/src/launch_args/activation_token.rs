//! 激活凭证的交接格式（纯逻辑，读写文件在 `single_instance_linux`）。
//!
//! Wayland 上应用不能自己抢焦点，要拿启动它的那一方（Dock、文件管理器）给的激活凭证
//! （`XDG_ACTIVATION_TOKEN`；X11 上是带时间戳的 `DESKTOP_STARTUP_ID`）才能把窗口提到前面。
//! 凭证在第二个进程的环境变量里，单实例插件只转 argv 和工作目录，不转环境变量，所以第二个
//! 进程在被拦下之前把凭证写进用户运行目录里的一个小文件，第一个实例在单实例回调里取走。
//!
//! 只有 Linux 用到；格式和判断不分平台，单测各平台都跑。

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

/// 按先后找的环境变量：Wayland 的激活凭证优先，X11 的启动标识其次。
pub(crate) const TOKEN_ENV_VARS: [&str; 2] = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"];
/// 第二个进程写下凭证到第一个实例取走只隔一次 D-Bus 往返（未实测，按秒级以内估）；
/// 超过这么久的是上次留下的，不用。
pub(crate) const TOKEN_MAX_AGE_MS: u64 = 5_000;
/// 凭证文件名的后缀，前面是主程序文件名（正式版、内部版各用各的）。
const TOKEN_FILE_SUFFIX: &str = ".activation-token";
/// 主程序文件名取不到时用的名字：Linux 正式包的主程序名（Q-321 甲）。
const FALLBACK_PROGRAM: &str = crate::sidecar::bin_names::LINUX_MAIN_PROGRAM;
/// 记录的第一行：格式版本。
const RECORD_VERSION: &str = "v1";
/// 凭证长度上限：桌面环境给的都在一两百字节以内，超长的不收。
const TOKEN_MAX_LEN: usize = 1024;
/// X11 启动标识里时间戳的标记：`…_TIME<毫秒级 X 服务器时间>`。
const X11_TIME_MARK: &str = "_TIME";

/// 从环境变量里挑凭证：按 [`TOKEN_ENV_VARS`] 的先后，第一个非空且合格的。
pub(crate) fn pick_token(lookup: impl Fn(&str) -> Option<String>) -> Option<String> {
    TOKEN_ENV_VARS
        .iter()
        .filter_map(|&name| lookup(name))
        .map(|value| value.trim().to_owned())
        .find(|value| is_valid_token(value))
}

/// 凭证文件名：主程序文件名里只留字母、数字和 `.`、`-`、`_`，其余换成 `_`。
pub(crate) fn file_name(program: &str) -> String {
    let cleaned: String = program
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = if cleaned.is_empty() {
        FALLBACK_PROGRAM
    } else {
        cleaned.as_str()
    };
    format!("{stem}{TOKEN_FILE_SUFFIX}")
}

/// 写进文件的一条记录：版本、写入进程号、写入时间（毫秒）、凭证，各占一行。
pub(crate) fn encode(pid: u32, written_at_ms: u64, token: &str) -> String {
    format!("{RECORD_VERSION}\n{pid}\n{written_at_ms}\n{token}\n")
}

/// 取出能用的凭证：格式对、不是本进程自己写的（第一个实例冷启动时也会写一份）、写下不超过
/// [`TOKEN_MAX_AGE_MS`]。时间倒流（改了系统时间）超过同样的量也不用。
pub(crate) fn decode_fresh(text: &str, own_pid: u32, now_ms: u64) -> Option<String> {
    let lines: Vec<&str> = text.lines().collect();
    let [version, pid, written_at, token] = lines.as_slice() else {
        return None;
    };
    if *version != RECORD_VERSION {
        return None;
    }
    let pid: u32 = pid.parse().ok()?;
    let written_at: u64 = written_at.parse().ok()?;
    if pid == own_pid || now_ms.abs_diff(written_at) > TOKEN_MAX_AGE_MS {
        return None;
    }
    is_valid_token(token).then(|| (*token).to_owned())
}

/// X11 启动标识里带的时间戳（`_TIME` 后面那串数字）；没有或不是数字时为 `None`。
pub(crate) fn startup_timestamp(startup_id: &str) -> Option<u32> {
    let (_, digits) = startup_id.rsplit_once(X11_TIME_MARK)?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// 凭证不空、不超长、没有控制字符（一行一个字段，换行会把记录拆乱）。
fn is_valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= TOKEN_MAX_LEN && !token.chars().any(char::is_control)
}
