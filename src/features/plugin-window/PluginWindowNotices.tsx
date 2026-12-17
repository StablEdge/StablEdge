import { Info, MapPin, TriangleAlert, X } from "../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import type { PluginWindowBootstrap } from "../../platform/pluginWindows";
import { isTransparencyDegraded } from "./pluginWindowCapabilities";

/**
 * 窗口顶部的一次性提示：首次以「自定坐标」权限打开时的说明（方案 §6 `position_notice`），
 * 以及透明效果降级。都可关闭，只在本次打开内有效。
 */
export function PluginWindowNotices({
  bootstrap,
  pluginName,
}: {
  bootstrap: PluginWindowBootstrap;
  pluginName: string;
}) {
  const { t } = useTranslation("workspace");
  const [positionOpen, setPositionOpen] = useState(bootstrap.position_notice);
  const [degradedOpen, setDegradedOpen] = useState(() => isTransparencyDegraded(bootstrap));
  if (!positionOpen && !degradedOpen) return null;

  const dismiss = (onDismiss: () => void) => (
    <button
      type="button"
      onClick={onDismiss}
      aria-label={t("pluginWindow.dismissNotice")}
      title={t("pluginWindow.dismissNotice")}
      className="rounded p-0.5 hover:bg-surface-hover"
    >
      <X size={12} />
    </button>
  );

  return (
    <div
      className="absolute inset-x-2 top-2 z-[205] flex flex-col gap-2"
      data-plugin-window-notices
    >
      {positionOpen && (
        <InlineAlert
          tone="info"
          icon={<Info size={14} />}
          actions={dismiss(() => setPositionOpen(false))}
          data-plugin-window-notice="position"
        >
          {t("pluginWindow.positionNotice", { plugin: pluginName })}
        </InlineAlert>
      )}
      {degradedOpen && (
        <InlineAlert
          tone="warning"
          icon={<TriangleAlert size={14} />}
          actions={dismiss(() => setDegradedOpen(false))}
          data-plugin-window-notice="transparency"
        >
          {t("pluginWindow.transparencyDegraded")}
        </InlineAlert>
      )}
    </div>
  );
}

/**
 * 「可自行移动」的常驻角标：插件拿到 `ui.window.position` 后，窗口左上角始终有宿主画的
 * 标记，不接收点击，插件无法遮挡。
 */
export function PluginWindowPositionBadge({ pluginName }: { pluginName: string }) {
  const { t } = useTranslation("workspace");
  const label = t("pluginWindow.positionBadge", { plugin: pluginName });
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-plugin-window-position-badge
      // plugin-window-bg: allow — 「插件可定位窗口」安全角标（方案要求宿主可见），10px 圆角小块。
      className="pointer-events-none absolute left-1 top-1 z-[205] flex items-center justify-center rounded bg-surface/80 p-0.5 text-fg-muted"
    >
      <MapPin size={10} />
    </span>
  );
}
