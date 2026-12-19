/// 允许内嵌浏览器标签加载的 URL scheme 白名单。
///
/// 远端 `http`/`https`、opaque `data`/`about`，以及本地 `file`（仅本地 HTML
/// 预览，且目标路径经 `ensure_file_url_in_scope` 限制在工作区内）。显式拒绝
/// `tauri` / `asset` 等会触达本地 app / 资源 origin 的 scheme。
/// 本地预览协议在 Windows 上表现为 `http://stabledge-preview.localhost`，macOS 上是
/// 自定义 scheme，需单独放行（是否可用另由 `preview_nav::prepare_tab_url` 判定）。
#[cfg(windows)]
pub(super) const ALLOWED_URL_SCHEMES: &[&str] = &["http", "https", "data", "about", "file"];
#[cfg(not(windows))]
pub(super) const ALLOWED_URL_SCHEMES: &[&str] = &[
    "http",
    "https",
    "data",
    "about",
    "file",
    super::preview_protocol::PREVIEW_SCHEME,
];

/// 本地文件 scheme：创建 / 导航 / 页内跳转三处都按它触发工作区 scope 校验。
pub(super) const FILE_SCHEME: &str = "file";

/// 宿主待发导航标记的有效期：宿主 `navigate` 之后到 `on_navigation` 回调之间的
/// 窗口，超时作废，避免残留标记放行之后无关的页内跳转。
pub(super) const HOST_NAV_MARK_TTL: std::time::Duration = std::time::Duration::from_secs(10);

/// 强制刷新走的 DevTools 协议方法（WebView2 `CallDevToolsProtocolMethod`）。
#[cfg(windows)]
pub(super) const CDP_PAGE_RELOAD: &str = "Page.reload";

/// `Page.reload` 参数：忽略缓存，CSS/JS/图片等子资源全部重新请求。
#[cfg(windows)]
pub(super) const CDP_RELOAD_IGNORE_CACHE_PARAMS: &str = r#"{"ignoreCache":true}"#;

/// favicon 抓取超时（秒）：best-effort，超时即回退地球图标。
pub(super) const FAVICON_FETCH_TIMEOUT_SECS: u64 = 5;

/// favicon 最大字节数（512 KiB）：超限丢弃，避免把超大响应塞进 data: URL。
pub(super) const FAVICON_MAX_BYTES: usize = 512 * 1024;

/// favicon 抓取使用的 UA：部分站点（Cloudflare / Vercel 等）对空 UA 直接拦截或
/// 返回挑战页，导致取不到图标。用主流桌面 Chrome UA 走 best-effort 探测。
pub(super) const FAVICON_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/// macOS 内嵌 WKWebView 的默认 UA 缺少结尾的 `Version/<x> Safari/605.1.15` 标记
/// （形如 `...AppleWebKit/605.1.15 (KHTML, like Gecko)` 即截断），百度、B 站等站点的
/// 风控会据此把它判成未知/自动化客户端，返回空白页或强制跳转验证码/登录墙。补齐成
/// 完整 Safari UA 后即按正常桌面浏览器对待。WebKit token `605.1.15` 为 Safari 固定值，
/// 与 `Version` 解耦，仅 macOS 需要覆盖（Windows 用 WebView2、Linux 用 WebKitGTK 各自正常）。
#[cfg(target_os = "macos")]
pub(super) const MACOS_BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";

/// 解析页面 `<link rel=icon>` 时最多扫描的 HTML 字节数（图标声明都在 <head>，
/// 256 KiB 足够覆盖且避免把整页大文档读进内存）。
pub(super) const FAVICON_HTML_SCAN_MAX_BYTES: usize = 256 * 1024;

/// HTML 里既没有 `<link rel=icon>` 也没有 manifest 图标时，最后按约定路径兜底
/// 尝试（Apple 触屏图标惯例，很多站点即使不在 `<head>` 里声明也放了这个文件）。
pub(super) const FAVICON_STATIC_FALLBACK_PATHS: &[&str] =
    &["/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"];

/// 站点自身拒绝抓取或根本没有声明图标时的最终兜底：公共 favicon 索引服务。
///
/// 只发送 host，不带路径、query 或用户输入内容；排序上放在站点自有声明之后，
/// 避免第三方索引覆盖站点最新图标。DuckDuckGo 的 `ip3` 路径有时收录更全；
/// Google S2 对 `domain_url` 的 SVG/PNG 兼容更稳定，二者互补。
pub(super) const FAVICON_SERVICE_FALLBACKS: &[&str] = &[
    "https://icons.duckduckgo.com/ip3/{host}.ico",
    "https://www.google.com/s2/favicons?domain_url=https%3A%2F%2F{host}&sz=64",
];

/// 子 WebView 不暴露 Tauri IPC，页面里的 `target=_blank` / `window.open`
/// 只能依赖 WebView2 的新窗口回调；部分站点会被运行时弹窗策略直接吞掉，表现为
/// “按钮没反应”。这里把常见新窗口意图改写成宿主伪 scheme
/// （`__STABLEDGE_OPEN_SCHEME__://tab?url=...`）再交原生新窗口回调识别，由前端在
/// 编辑器内新建浏览器标签——比直接放行真实 `window.open` 更稳定。
///
/// 模板里的占位符由 `browser_nav_intercept_script` 用 Rust 侧唯一来源常量替换，
/// 避免 scheme 字面量在脚本与 Rust 分支散落两份。
///
/// `HOST_SCHEMES` 列出宿主自己的伪 scheme（脚本化下载、登录表单上报）：这些
/// `window.open` 是其它注入脚本发给宿主 `on_new_window` 的信令，必须原样放行，
/// 否则会被包成 `stabledge-open://tab?url=stabledge-login-detect://...`，宿主
/// 识别不出信令、前端却收到一个非法 URL 的「新标签」——表现为每进入一个带
/// 密码框的页面就多弹一个打不开的标签。
///
/// 新标签意图的 `window.open` 返回替身窗口（`pendingWindow`）而不是 `null`：站点常先
/// `const w = window.open()` 占位、异步拿到地址后再 `w.location = url`。真实弹窗会被
/// 宿主 Deny、页面拿到 `null`，后续赋值直接抛错——只开出一个空白标签，即 ISSUE-0053
/// 的「二次跳转失败」。替身只认第一个非空地址，拿到时才发新标签请求。
pub(super) const BROWSER_NAV_INTERCEPT_SCRIPT_TEMPLATE: &str = r#"
(() => {
  const HOST_SCHEMES = ["__STABLEDGE_DOWNLOAD_SCHEME__:", "__STABLEDGE_LOGIN_DETECT_SCHEME__:"];
  const isHostScheme = (raw) => {
    const value = String(raw || "");
    return HOST_SCHEMES.some((scheme) => value.startsWith(scheme));
  };
  const originalOpen = window.open;

  const requestNewTab = (raw) => {
    if (!raw) return null;
    let resolved;
    try {
      resolved = new URL(String(raw), window.location.href).href;
    } catch (_) {
      return null;
    }
    try {
      const request = new URL("__STABLEDGE_OPEN_SCHEME__://tab");
      request.searchParams.set("url", resolved);
      originalOpen.call(window, request.href, "_blank", "noopener,noreferrer");
    } catch (_) {}
    return null;
  };

  const isBlankUrl = (raw) => {
    const value = String(raw == null ? "" : raw).trim();
    return value === "" || value === "about:blank";
  };

  const pendingWindow = (initial) => {
    let requested = false;
    const go = (raw) => {
      if (requested || isBlankUrl(raw)) return;
      requested = true;
      requestNewTab(raw);
    };
    go(initial);
    const location = {
      assign: go,
      replace: go,
      reload() {},
      toString: () => "about:blank",
      get href() { return "about:blank"; },
      set href(value) { go(value); },
    };
    const stub = {
      closed: false,
      opener: null,
      document: { open() {}, write() {}, writeln() {}, close() {} },
      close() { stub.closed = true; },
      focus() {},
      blur() {},
      postMessage() {},
      get location() { return location; },
      set location(value) { go(value); },
    };
    return stub;
  };

  window.open = function(url, target, features) {
    if (url && isHostScheme(url)) {
      return originalOpen.call(window, url, target || "_blank", features);
    }
    if (!target || target === "_blank" || target === "_new") {
      return pendingWindow(url);
    }
    return originalOpen.call(window, url, target, features);
  };

  document.addEventListener("click", (event) => {
    const anchor = event.target && event.target.closest
      ? event.target.closest("a[target='_blank'], a[target='_new']")
      : null;
    if (!anchor || anchor.download || !anchor.href) return;
    if (isHostScheme(anchor.href)) return;
    event.preventDefault();
    event.stopPropagation();
    requestNewTab(anchor.href);
  }, true);

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form || !form.matches || !form.matches("form[target='_blank'], form[target='_new']")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const method = String(form.method || "get").toLowerCase();
    if (method !== "get") {
      return requestNewTab(form.action || window.location.href);
    }
    const params = new URLSearchParams(new FormData(form));
    const target = new URL(form.action || window.location.href, window.location.href);
    target.search = params.toString();
    requestNewTab(target.href);
  }, true);
})();
"#;
