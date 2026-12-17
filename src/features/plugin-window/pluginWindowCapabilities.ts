import type { PluginWindowBootstrap, PluginWindowCapabilities } from "../../platform/pluginWindows";
import { PLUGIN_WINDOW_CHROME } from "./constants";

/**
 * 透明无框窗口的唯一判断（宿主 Rust 侧对应 `WindowSpec::is_transparent_frameless`）。
 *
 * 成立时插件自绘内容以外的像素必须全透明：宿主不得挂背板、铺底色或描边（用户 11-03
 * 硬约束，`npm run check:plugin-window-transparency` 静态检查）。
 */
export function isTransparentFramelessWindow(
  capabilities: Pick<PluginWindowCapabilities, "chrome" | "transparent">,
): boolean {
  return capabilities.chrome === PLUGIN_WINDOW_CHROME.FRAMELESS && capabilities.transparent;
}

/** 声明了透明但实际没生效（未授权或 Win10 专版等平台降级）。 */
export function isTransparencyDegraded(bootstrap: PluginWindowBootstrap): boolean {
  if (bootstrap.capabilities.chrome !== PLUGIN_WINDOW_CHROME.FRAMELESS) return false;
  if (isTransparentFramelessWindow(bootstrap.capabilities)) return false;
  const declared = bootstrap.plugin.manifest.contributions?.windows.find(
    (window) => window.id === bootstrap.window_id,
  );
  return declared?.transparent === true;
}
