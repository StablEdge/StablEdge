//! GUI 壳转发器自有的线上常量：错误码、`app_server.host_lost` 事件、退出码（GUI 壳协议 §7）。
//!
//! `scripts/gen-app-shell-schema.mjs --check` 按 `pub const NAME: &str = "…";` 和
//! `pub const EXIT_…: i32 = n;` 两种格式读这个文件，和 `docs/app-shell/app-shell-v1.source.json`
//! 的 `forwarder` 段逐个核对：改名、改值、加减都要两边一起改，别换写法。
//! 这里不放别的 `EXIT_` 整数或 `APP_SERVER_` 开头的字符串，否则检查会当成没登记的码。

/// 拉不起宿主，或者超时没等到桥文件。回完以 [`EXIT_HOST_UNAVAILABLE`] 退出。
pub const APP_SERVER_HOST_UNAVAILABLE: &str = "APP_SERVER_HOST_UNAVAILABLE";
/// 壳的第一行不是 `hello`。回完以 [`EXIT_HELLO_REQUIRED`] 退出。
pub const APP_SERVER_HELLO_REQUIRED: &str = "APP_SERVER_HELLO_REQUIRED";

/// 宿主断开时转发器推给壳的唯一一种自有事件，推完以 [`EXIT_HOST_LOST`] 退出。
pub const HOST_LOST_EVENT: &str = "app_server.host_lost";
/// `host_lost` 的 `data.reason`：宿主正常关了连接（退出、重启）。
pub const HOST_LOST_CLOSED: &str = "closed";
/// `host_lost` 的 `data.reason`：读写连接出错。
pub const HOST_LOST_IO_ERROR: &str = "io_error";

/// 两个转发器错误码的文案（`tui:bridge.` 前缀下，宿主键表自动带上）。
pub const HOST_UNAVAILABLE_KEY: &str = "tui:bridge.appServerHostUnavailable";
pub const HELLO_REQUIRED_KEY: &str = "tui:bridge.appServerHelloRequired";
/// 在控制台里直接运行时写到 stderr 的提示。
pub const NOT_PIPED_KEY: &str = "tui:bridge.appServerNotPiped";

/// stdin 读到 EOF，正常结束（这条连接起的轮次随之中止）。
pub const EXIT_OK: i32 = 0;
/// 第一行不是 `hello`。
pub const EXIT_HELLO_REQUIRED: i32 = 2;
/// 宿主拉不起来或连不上。
pub const EXIT_HOST_UNAVAILABLE: i32 = 3;
/// 宿主断开（已先推 [`HOST_LOST_EVENT`]）。
pub const EXIT_HOST_LOST: i32 = 4;
/// 握手被拒：令牌重试一次后仍不对，或协议版本不兼容。
pub const EXIT_HANDSHAKE_REJECTED: i32 = 5;
/// stdin / stdout 不是管道或文件（在控制台里直接运行）。
pub const EXIT_NOT_PIPED: i32 = 6;
