//! 零魔法值：超时、体积、UA、引擎模板。

/// GET 默认超时（秒）。
pub const DEFAULT_TIMEOUT_SECS: u64 = 15;
/// GET 超时上限（秒）。
pub const MAX_TIMEOUT_SECS: u64 = 60;
/// 原始响应体上限（字节）。
pub const MAX_DOWNLOAD_BYTES: usize = 2 * 1024 * 1024;
/// 回传模型的正文字符上限（Unicode 标量）。
pub const MAX_CONTENT_CHARS: usize = 64 * 1024;
/// search 默认条数。
pub const DEFAULT_SEARCH_RESULTS: usize = 5;
/// search 条数上限。
pub const MAX_SEARCH_RESULTS: usize = 10;

/// 固定桌面浏览器兼容 UA；保留产品标识，避免 Baidu 直接返回安全验证页。
pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 \
StablEdge-WebResearch/0.1";

/// Accept：优先 markdown。
pub const ACCEPT_HEADER: &str = "text/markdown, text/html;q=0.9, text/plain;q=0.8, */*;q=0.1";

/// 百度网页搜索 URL 模板；`{query}` 为 urlencoding 后的关键词。
pub const BAIDU_HTML_SEARCH_URL_TEMPLATE: &str = "https://www.baidu.com/s?wd={query}";
/// Google 网页搜索 URL 模板；`{query}` 为 urlencoding 后的关键词。
pub const GOOGLE_HTML_SEARCH_URL_TEMPLATE: &str = "https://www.google.com/search?q={query}";

/// 引擎 id：百度网页版（国内默认）。
pub const ENGINE_BAIDU_HTML: &str = "baidu_html";
/// 引擎 id：Google 网页版。
pub const ENGINE_GOOGLE_HTML: &str = "google_html";
/// 可选的引擎（设置页与终端 `settings.web_research.get` 按这个顺序列）。
pub const SUPPORTED_ENGINES: [&str; 2] = [ENGINE_BAIDU_HTML, ENGINE_GOOGLE_HTML];
/// 搜索模板占位符。
pub const SEARCH_QUERY_PLACEHOLDER: &str = "{query}";

/// 偏好文件名（相对 user_root）。
pub const PREFS_FILE_NAME: &str = "web_research_prefs.json";

/// 偏好 schema 版本。v3 将可选引擎收敛为 Baidu / Google。
pub const PREFS_SCHEMA_VERSION: u32 = 3;
