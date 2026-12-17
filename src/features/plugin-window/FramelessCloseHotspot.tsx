import { X } from "../../shared/ui/icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PLUGIN_WINDOW_CLOSE_HOTSPOT_PX, PLUGIN_WINDOW_CLOSE_HOVER_DELAY_MS } from "./constants";

const HOTSPOT_STYLE = {
  width: PLUGIN_WINDOW_CLOSE_HOTSPOT_PX,
  height: PLUGIN_WINDOW_CLOSE_HOTSPOT_PX,
} as const;

export interface FramelessCloseHotspotProps {
  onClose: () => void;
}

/**
 * `chrome: none` 外壳右上角的宿主热区（方案 §8）：始终盖在 iframe 之上，插件既遮不住
 * 也收不到这块的点击。iframe 会吞掉鼠标事件，所以不做整窗悬停，只在进入热区
 * 300 ms 后显示关闭角标；角标出现前点击不关窗，避免误触。
 */
export function FramelessCloseHotspot({ onClose }: FramelessCloseHotspotProps) {
  const { t } = useTranslation("workspace");
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clearTimer, []);

  return (
    <button
      type="button"
      data-plugin-window-close-hotspot
      data-visible={visible ? "true" : "false"}
      aria-label={t("pluginWindow.close")}
      title={t("pluginWindow.close")}
      style={HOTSPOT_STYLE}
      className={`absolute right-0 top-0 z-[210] flex items-center justify-center rounded-bl-md transition-colors ${
        // plugin-window-bg: allow — 关闭热区平时全透明，只在悬停延时后显示，是宿主的唯一控件。
        visible ? "bg-danger text-on-accent" : "bg-transparent text-transparent"
      }`}
      onMouseEnter={() => {
        clearTimer();
        timer.current = setTimeout(() => setVisible(true), PLUGIN_WINDOW_CLOSE_HOVER_DELAY_MS);
      }}
      onMouseLeave={() => {
        clearTimer();
        setVisible(false);
      }}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
      onClick={() => {
        if (visible) onClose();
      }}
    >
      <X size={12} />
    </button>
  );
}
