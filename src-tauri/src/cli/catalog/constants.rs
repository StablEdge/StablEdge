//! 推荐目录的常量：版本写法、命令模板占位符、超时、输出上限。供应商相关的值一律在 `data/*.json`。

use std::time::Duration;

/// 目录里的精确版本：`x.y.z[-pre]`，主 / 次 / 修订号无前导 0（与 npx spec 的版本段同一写法）。
pub const EXACT_VERSION_PATTERN: &str = r"^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$";
/// `--version` 输出里找版本号；不加 `\b`，`v1.0.69` 这种前缀写法也要认。
pub const VERSION_IN_TEXT_PATTERN: &str = r"[0-9]+\.[0-9]+\.[0-9]+";
/// 支持范围的两种比较符。
pub const RANGE_AT_LEAST: &str = ">=";
pub const RANGE_BELOW: &str = "<";

/// winget 锁版本：`winget install --id <pkg> --exact … --version <ver>`。
pub const WINGET_VERSION_FLAG: &str = "--version";
/// npm 包和版本的连接符：`<pkg>@<ver>`。
pub const NPM_VERSION_JOINER: char = '@';

/// 设备码登录 `poll` 参数里的占位符，整段替换成设备码（设备码只在内存里，不进日志）。
pub const DEVICE_CODE_PLACEHOLDER: &str = "{device_code}";
/// 授权链接只接受 https。
pub const VERIFICATION_URL_SCHEME: &str = "https://";

/// 状态查询、设备码登录第一步的等待上限（秒）。
pub const AUTH_STATUS_TIMEOUT_SECS: u64 = 30;
pub const DEVICE_LOGIN_START_TIMEOUT_SECS: u64 = 30;
/// 设备码登录等用户授权的上限（§2.4：10 分钟）。
pub const DEVICE_LOGIN_POLL_TIMEOUT_SECS: u64 = 600;
/// 可见终端登录等用户关窗口的上限：超时只停止等待并刷新一次状态，不结束用户的窗口。
pub const TERMINAL_LOGIN_WAIT: Duration = Duration::from_secs(1800);
/// 状态 / 登录命令输出的截断上限（字节）。
pub const AUTH_OUTPUT_MAX_BYTES: usize = 65_536;
/// 账号显示名的字符上限（只给界面看）。
pub const ACCOUNT_LABEL_MAX_CHARS: usize = 120;
