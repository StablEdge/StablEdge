/**
 * 宿主操作系统判定。只看 `navigator`，不调宿主命令：判定要在首帧之前同步可用。
 *
 * `navigator.platform` 已被标为过时，但 WebView2 / WKWebView / WebKitGTK 仍如实返回；为空时退回 UA。
 */

/** `navigator.platform` 在 Windows 上以 `Win` 开头（`Win32` / `Win64`）。 */
const WINDOWS_PLATFORM_RE = /^win/i;
/** WebView2 的 UA 带 `Windows NT x.y`。 */
const WINDOWS_USER_AGENT_RE = /windows/i;

/** `navigator.platform` 在 macOS 上是 `MacIntel`（Apple 芯片也如此）。 */
const MAC_PLATFORM_RE = /^mac/i;
/** WKWebView 的 UA 带 `Macintosh`。 */
const MAC_USER_AGENT_RE = /macintosh|mac os x/i;

/** `navigator.platform` 在 Linux 上形如 `Linux x86_64` / `Linux aarch64`（WebKitGTK）。 */
const LINUX_PLATFORM_RE = /^linux/i;
/** WebKitGTK 的 UA 带 `X11; Linux x86_64`（Wayland 下同样如此）。 */
const LINUX_USER_AGENT_RE = /\blinux\b/i;
/** Android 的 platform 也是 `Linux armv8l` 之类、UA 也带 `Linux`，只能靠 UA 里的 `Android` 排除。 */
const ANDROID_USER_AGENT_RE = /android/i;

/** 判定所需的 `navigator` 子集，测试可直接传对象。 */
export interface NavigatorLike {
  platform?: string;
  userAgent?: string;
}

function currentNavigator(): NavigatorLike | null {
  return typeof navigator === "undefined" ? null : navigator;
}

/** 是否运行在 Windows 宿主（WebView2）里；`null` 表示没有 navigator。 */
export function isWindowsHost(nav: NavigatorLike | null = currentNavigator()): boolean {
  if (!nav) return false;
  if (nav.platform) return WINDOWS_PLATFORM_RE.test(nav.platform);
  return WINDOWS_USER_AGENT_RE.test(nav.userAgent ?? "");
}

/** 是否运行在 macOS 宿主（WKWebView）里；`null` 表示没有 navigator。 */
export function isMacHost(nav: NavigatorLike | null = currentNavigator()): boolean {
  if (!nav) return false;
  if (nav.platform) return MAC_PLATFORM_RE.test(nav.platform);
  return MAC_USER_AGENT_RE.test(nav.userAgent ?? "");
}

/** 是否运行在 Linux 宿主（WebKitGTK）里；Android 不算；`null` 表示没有 navigator。 */
export function isLinuxHost(nav: NavigatorLike | null = currentNavigator()): boolean {
  if (!nav) return false;
  const userAgent = nav.userAgent ?? "";
  if (ANDROID_USER_AGENT_RE.test(userAgent)) return false;
  if (nav.platform) return LINUX_PLATFORM_RE.test(nav.platform);
  return LINUX_USER_AGENT_RE.test(userAgent);
}
