import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { createPluginChipElement } from "../../chat/plugin-chip-drag/pluginChipPort";
import { chipDragPreview } from "./chipDragPreviewStore";
import { CHIP_DRAG_I18N_KEY, CHIP_DRAG_PREVIEW_OFFSET_PX } from "./constants";

/**
 * 透明硬规则（无边框插件窗口除插件自绘内容外全透明）：外层只是 `fixed` 定位容器，不铺底色、
 * `pointer-events: none`，不挡插件也不改变命中；只有拖拽中、光标在本窗口内时才挂出来。
 */
const LAYER_CLASS =
  "pointer-events-none fixed left-0 top-0 z-modal flex flex-col items-start gap-1";
// plugin-window-bg: allow — 拖拽中跟随光标的一张提示小卡，不铺满窗口，松手或离开本窗口即消失。
const HINT_CLASS =
  "rounded-chat-tag border border-line bg-surface-elevated px-1.5 py-0.5 text-micro text-fg-secondary";

/**
 * 壳页画的宿主样式拖拽预览（插件不能自己画）。包裹元素由 `createPluginChipElement` 生成，
 * 与输入框里的包裹同款；坐标来自宿主读的系统光标。
 */
export function ChipDragPreviewLayer() {
  const { t } = useTranslation("workspace");
  const { decl, point } = useSyncExternalStore(chipDragPreview.subscribe, chipDragPreview.get);
  const slot = useRef<HTMLDivElement | null>(null);
  const visible = decl !== null && point !== null;

  useEffect(() => {
    const host = slot.current;
    if (!host || !decl || !visible) return undefined;
    const chip = createPluginChipElement(decl);
    host.replaceChildren(chip);
    return () => {
      host.replaceChildren();
    };
  }, [decl, visible]);

  if (!visible) return null;
  return (
    <div
      className={LAYER_CLASS}
      data-plugin-chip-drag-preview
      aria-hidden
      style={{
        transform: `translate(${point.x + CHIP_DRAG_PREVIEW_OFFSET_PX}px, ${point.y + CHIP_DRAG_PREVIEW_OFFSET_PX}px)`,
      }}
    >
      <div ref={slot} />
      <span className={HINT_CLASS}>{t(CHIP_DRAG_I18N_KEY.HINT)}</span>
    </div>
  );
}
