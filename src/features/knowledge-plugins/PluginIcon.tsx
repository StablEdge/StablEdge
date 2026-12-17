import { Blocks } from "../../shared/ui/icons";
import { useEffect, useState } from "react";
import { PLUGIN_ICON_DISPLAY_PX } from "../../entities/knowledge-plugin/constants";
import { logger } from "../../platform/log";
import { fetchPluginIconDataUrl } from "../../platform/pluginWorkspace";

/**
 * 插件图标槽：固定 CSS 尺寸，源图为 200×200 PNG（旧包 256×256；安装期硬校验）。
 * 未声明图标、文件缺失或哈希漂移时回退占位符，不做任何拉伸补偿。
 */
export function PluginIcon({
  pluginId,
  hasIcon,
  sizePx = PLUGIN_ICON_DISPLAY_PX,
  alt,
}: {
  pluginId: string;
  hasIcon: boolean;
  sizePx?: number;
  alt?: string;
}) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!hasIcon) {
      setDataUrl(null);
      return;
    }
    let alive = true;
    void fetchPluginIconDataUrl(pluginId)
      .then((value) => {
        if (alive) setDataUrl(value);
      })
      .catch((reason) => {
        logger.warn("[knowledge-plugins] icon load failed", reason);
        if (alive) setDataUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [pluginId, hasIcon]);

  const box = { width: sizePx, height: sizePx };
  if (!dataUrl) {
    return (
      <span
        aria-hidden
        style={box}
        className="flex shrink-0 items-center justify-center rounded-lg bg-surface-active text-fg-subtle"
      >
        <Blocks size={Math.round(sizePx * 0.55)} />
      </span>
    );
  }
  return (
    <img src={dataUrl} alt={alt ?? ""} style={box} className="shrink-0 rounded-lg object-contain" />
  );
}
