/**
 * macOS 12 / 13：WebView 太旧时提示用户更新 Safari（保护清单 §41）。
 *
 * 主程序在 macOS 12 / 13 上会改用 Safari 升级带来的新版 WebKit（src-tauri/src/macos_staged_webkit.rs）。
 * 用户从没更新过 Safari 时没有新版可用，系统自带的 WebKit 不支持 `color-mix()`，界面颜色整套失效。
 * 这时在页面顶部放一条实底提示（全部内联样式，不依赖主题 token），引导到软件更新。
 *
 * 只在 macOS 判断；Windows 的 WebView2 和 macOS 14+ 都支持 color-mix，不会出现。
 */
import { isMacOS } from "./os";

const NOTICE_ID = "se-legacy-webkit-notice";

/** 当前 WebView 是否缺前端依赖的 CSS 能力。 */
export function isLegacyWebKit(supports: (property: string, value: string) => boolean): boolean {
  return !supports("color", "color-mix(in srgb, red 50%, blue)");
}

function noticeText(language: string): string {
  return language.toLowerCase().startsWith("zh")
    ? "当前系统的网页组件版本过旧，界面可能显示异常。请在「系统偏好设置 › 软件更新」中将 Safari 更新到最新版本，然后重新打开 StablEdge。"
    : "The system web engine is out of date, so the interface may not display correctly. Update Safari in System Preferences › Software Update, then reopen StablEdge.";
}

export function installLegacyWebKitNotice(): void {
  if (!isMacOS() || typeof CSS === "undefined" || typeof CSS.supports !== "function") return;
  if (!isLegacyWebKit((p, v) => CSS.supports(p, v))) return;
  if (document.getElementById(NOTICE_ID)) return;
  const bar = document.createElement("div");
  bar.id = NOTICE_ID;
  bar.setAttribute("role", "alert");
  bar.textContent = noticeText(navigator.language || "");
  Object.assign(bar.style, {
    position: "fixed",
    top: "0",
    left: "0",
    right: "0",
    zIndex: "2147483647",
    padding: "10px 16px 10px 88px",
    background: "#fff4d6",
    color: "#5c4400",
    borderBottom: "1px solid #e8c766",
    font: "13px/1.5 -apple-system, BlinkMacSystemFont, sans-serif",
  });
  document.body.appendChild(bar);
}
