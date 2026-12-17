import type { ReactNode } from "react";
import { CustomTitlebar } from "../../components/chrome/CustomTitlebar";
import type { PluginWindowChrome } from "../../generated/commands";
import { FramelessCloseHotspot } from "./FramelessCloseHotspot";
import { PLUGIN_WINDOW_CHROME } from "./constants";
import { isTransparentFramelessWindow } from "./pluginWindowCapabilities";

const FRAME_BASE_CLASS = "relative flex h-screen w-screen flex-col overflow-hidden";
// plugin-window-bg: allow — app 外壳不是无框窗口，套宿主背板与标题栏，与工作区窗口一致。
const APP_FRAME_CLASS = `${FRAME_BASE_CLASS} bg-system-backdrop`;
// plugin-window-bg: allow — app / system 外壳的内容区铺实色，不属于无框窗口。
const FRAMED_CONTENT_CLASS = "bg-surface";
// plugin-window-bg: gated — 只在 isTransparentFramelessWindow 为假（透明降级）时使用；
// 用浮层表面色而不是 bg-surface：深色下 --surface 近黑，降级底不能是黑色（系统再切圆角）。
const DEGRADED_FRAMELESS_CLASS = "bg-surface-elevated";
const TRANSPARENT_CLASS = "bg-transparent";

export interface PluginWindowFrameProps {
  chrome: PluginWindowChrome;
  /** 实际生效的透明（降级后）；只对 `none` 外壳有意义。 */
  transparent: boolean;
  /** 宿主拼好「插件名 · 」前缀后的完整标题。 */
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 三种外壳（方案 §7.2）：
 * - `app`：应用统一自绘标题栏，套背板，与工作区窗口一致；
 * - `system`：原生标题栏（宿主已开 decorations），壳页只铺内容；
 * - `none`：全部像素交给插件，只保留右上角宿主关闭热区。透明生效时宿主一个像素也不画
 *   （用户 11-03 硬约束）；降级为不透明时铺主题浮层色，圆角由系统切。
 */
export function PluginWindowFrame({
  chrome,
  transparent,
  title,
  onClose,
  children,
}: PluginWindowFrameProps) {
  if (chrome === PLUGIN_WINDOW_CHROME.APP) {
    return (
      <div className={APP_FRAME_CLASS} data-plugin-window-chrome={chrome}>
        <CustomTitlebar variant="solid" onCloseRequest={onClose}>
          <span className="min-w-0 truncate text-body font-medium text-fg" title={title}>
            {title}
          </span>
        </CustomTitlebar>
        <div className={`relative min-h-0 flex-1 ${FRAMED_CONTENT_CLASS}`}>{children}</div>
      </div>
    );
  }
  if (chrome === PLUGIN_WINDOW_CHROME.FRAMELESS) {
    const clear = isTransparentFramelessWindow({ chrome, transparent });
    return (
      <div
        className={`${FRAME_BASE_CLASS} ${clear ? TRANSPARENT_CLASS : DEGRADED_FRAMELESS_CLASS}`}
        data-plugin-window-chrome={chrome}
        data-plugin-window-transparent={clear ? "true" : "false"}
      >
        <div className="relative min-h-0 flex-1">{children}</div>
        <FramelessCloseHotspot onClose={onClose} />
      </div>
    );
  }
  return (
    <div
      className={`${FRAME_BASE_CLASS} ${FRAMED_CONTENT_CLASS}`}
      data-plugin-window-chrome={chrome}
    >
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}
