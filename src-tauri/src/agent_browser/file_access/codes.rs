//! Agent 浏览器 `file://` 守卫的错误码与协议常量（错误码登记见 `docs/error-codes.md`）。

use std::time::Duration;

/// `file://` URL 本身不合规（远程主机、设备路径、备用数据流、编码分隔符等），
/// 未进入路径判定就被拒绝。
pub const ERROR_FILE_URL_REJECTED: &str = "BROWSER_FILE_URL_REJECTED";
/// 当前后端拦不住页面内的 `file://` 请求（内嵌 WebView2 兜底），入口一律拒绝；
/// 或 Edge 会话的守卫没能在时限内就绪（启动前已存在的 target 没挂好也关不掉、下载禁不掉等），
/// 进程已杀掉。
pub const ERROR_FILE_GUARD_UNAVAILABLE: &str = "BROWSER_FILE_GUARD_UNAVAILABLE";
/// 新标签没能在时限内挂上 `file://` 拦截（Fetch 启用失败或附加超时），标签已关闭。
pub const ERROR_FILE_GUARD_NOT_ARMED: &str = "BROWSER_FILE_GUARD_NOT_ARMED";

/// URL scheme：本地文件。
pub const FILE_SCHEME: &str = "file";
/// 入口唯一放行的 `about:` 页面；其余 `about:xxx` 会被 Chromium 改写成内部页。
pub const ABOUT_BLANK: &str = "about:blank";

/// `Fetch.enable` 的拦截模式：只拦本地文件请求，网页请求不进宿主。
pub const FETCH_FILE_URL_PATTERN: &str = "file://*";
/// `Fetch.enable` 的拦截阶段：请求发出前判定，不读响应。
pub const FETCH_REQUEST_STAGE: &str = "Request";
/// `Fetch.failRequest` 的拒绝原因，页面上显示为 `ERR_ACCESS_DENIED`。
pub const FETCH_DENY_REASON: &str = "AccessDenied";
/// 宿主生成的目录索引页的 HTTP 状态与类型（`Fetch.fulfillRequest`）。
pub const INDEX_RESPONSE_CODE: u16 = 200;
pub const INDEX_CONTENT_TYPE: &str = "text/html; charset=utf-8";
/// 目录索引最多列出的条目数；超出部分不展示，避免巨型目录拖住判定。
pub const INDEX_MAX_ENTRIES: usize = 1_000;

/// 需要挂守卫的自动附加 target 类型：它们还能继续派生子 target（OOPIF、弹窗）。
pub const RECURSIVE_ATTACH_TYPES: &[&str] = &["page", "iframe"];
/// 新标签等待守卫就绪的上限；超时即关标签，不给它不受拦截地加载的机会。
pub const TARGET_ARM_TIMEOUT: Duration = Duration::from_secs(10);
/// 会话启动时等启动前已存在的 target 全部挂好守卫的上限；超时仍未挂好的关掉。
pub const GUARD_READY_TIMEOUT: Duration = Duration::from_secs(10);
/// `Browser.setDownloadBehavior` 的行为：Agent 浏览器不落地任何下载。
pub const DOWNLOAD_BEHAVIOR_DENY: &str = "deny";

/// Windows 保留设备名：路径段（去掉扩展名后）命中即拒绝，防止打开设备而非文件。
/// 只有 Windows 那份路径形态（`local_form/drive.rs`）用。
#[cfg(windows)]
pub const RESERVED_DEVICE_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "CONIN$",
    "CONOUT$",
];
/// 文件名里 Windows 不允许、却可能被当作通配或流语法解释的字符。同样只有 Windows 那份用。
#[cfg(windows)]
pub const FORBIDDEN_PATH_CHARS: &[char] = &['*', '?', '"', '<', '>', '|', ':'];
/// 解码前就要拒绝的编码序列：编码后的路径分隔符与 NUL（小写比较）。
pub const FORBIDDEN_ENCODED_SEQUENCES: &[&str] = &["%5c", "%2f", "%00"];
/// 识别设备 / UNC 形态前先做的「宽松解码」（小写比较）：编码过的分隔符、点、问号
/// 一律还原，反斜杠视同斜杠，避免靠编码或分隔符写法绕开下面的标记。只用于识别，不用于转换。
pub const DEVICE_DETECTION_DECODES: &[(&str, &str)] = &[
    // WHATWG 解析会删掉 URL 中任意位置的 tab / 换行，先删掉才能看到解析器眼里的样子。
    ("\t", ""),
    ("\n", ""),
    ("\r", ""),
    ("\\", "/"),
    ("%5c", "/"),
    ("%2f", "/"),
    ("%2e", "."),
    ("%3f", "?"),
];
/// Win32 设备命名空间（`\\.\`）与免解析前缀（`\\?\`）在 URL 里的样子（已按上表还原）。
pub const DEVICE_PATH_MARKERS: &[&str] = &["//./", "//?/"];
/// `file:` 之后最多几个前导斜杠：`//` 权威部分 + 盘符前的根 `/`。再多就是 UNC / 设备形态。
pub const MAX_URL_LEADING_SLASHES: usize = 3;
/// 解析后的 URL 路径最多几个前导斜杠：只有根 `/`，多出来的空段是 UNC / 设备残留。
pub const MAX_PATH_LEADING_SLASHES: usize = 1;
