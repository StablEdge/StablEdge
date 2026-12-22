/**
 * 运行平台判定（同步、无副作用、可在渲染期安全调用）。
 *
 * 桌面三平台的 WebView（macOS WKWebView / Windows WebView2 / Linux WebKitGTK）
 * 的 `navigator.userAgent` 足以稳定区分宿主操作系统，无需引入额外的
 * `@tauri-apps/plugin-os` 依赖与异步初始化。判定结果在进程内不变，故缓存一次。
 */

/** macOS WKWebView 的 userAgent 含 `Macintosh` / `Mac OS X`。 */
const MACOS_UA_PATTERN = /Mac OS X|Macintosh/i;

let cachedIsMacOS: boolean | null = null;

/** 当前宿主是否为 macOS。 */
export function isMacOS(): boolean {
  if (cachedIsMacOS === null) {
    const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
    cachedIsMacOS = MACOS_UA_PATTERN.test(ua);
  }
  return cachedIsMacOS;
}
