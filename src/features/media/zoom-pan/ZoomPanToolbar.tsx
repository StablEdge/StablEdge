import { useTranslation } from "react-i18next";
import { Maximize, RotateCcw, RotateCw, ZoomIn, ZoomOut } from "../../../shared/ui/icons";
import type { ZoomPanState } from "./useZoomPan";
import { MIN_ZOOM, QUARTER_TURN_DEGREES, zoomPercent } from "./zoomPanMath";

const TOOL_BUTTON_CLASS =
  "flex h-8 w-8 items-center justify-center rounded text-fg-secondary hover:bg-surface-hover hover:text-fg disabled:opacity-40";
const ICON_SIZE = 16;

/**
 * 浮条的摆法：`overlay` 浮在画布底部正中（编辑区预览）；
 * `inline` 不带外框和定位，作为一组按钮放进外层工具栏（媒体查看器）。
 */
export type ZoomPanToolbarPlacement = "overlay" | "inline";

const PLACEMENT_CLASS: Readonly<Record<ZoomPanToolbarPlacement, string>> = {
  overlay:
    "absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-line bg-surface-elevated/95 p-1 shadow-lg backdrop-blur",
  inline: "flex shrink-0 items-center gap-1",
};

export interface ZoomPanToolbarProps {
  view: ZoomPanState;
  /** 给了才显示「适应窗口」。 */
  fitLabel?: string;
  placement?: ZoomPanToolbarPlacement;
}

/** 缩放、旋转浮条。 */
export function ZoomPanToolbar({ view, fitLabel, placement = "overlay" }: ZoomPanToolbarProps) {
  const { t } = useTranslation("editor");
  const { zoom, maxZoom } = view;
  return (
    <div className={PLACEMENT_CLASS[placement]} data-zoom-pan-toolbar={placement}>
      <button
        type="button"
        onClick={view.zoomOut}
        className={TOOL_BUTTON_CLASS}
        aria-label={t("preview.zoomOut")}
        title={t("preview.zoomOut")}
        disabled={zoom <= MIN_ZOOM}
      >
        <ZoomOut size={ICON_SIZE} />
      </button>
      <span className="w-12 shrink-0 select-none text-center text-caption tabular-nums text-fg-secondary">
        {zoomPercent(zoom)}%
      </span>
      <button
        type="button"
        onClick={view.zoomIn}
        className={TOOL_BUTTON_CLASS}
        aria-label={t("preview.zoomIn")}
        title={t("preview.zoomIn")}
        disabled={zoom >= maxZoom}
      >
        <ZoomIn size={ICON_SIZE} />
      </button>
      <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
      <button
        type="button"
        onClick={() => view.rotateBy(-QUARTER_TURN_DEGREES)}
        className={TOOL_BUTTON_CLASS}
        aria-label={t("preview.rotateLeft")}
        title={t("preview.rotateLeft")}
      >
        <RotateCcw size={ICON_SIZE} />
      </button>
      <button
        type="button"
        onClick={() => view.rotateBy(QUARTER_TURN_DEGREES)}
        className={TOOL_BUTTON_CLASS}
        aria-label={t("preview.rotateRight")}
        title={t("preview.rotateRight")}
      >
        <RotateCw size={ICON_SIZE} />
      </button>
      {fitLabel && (
        <button
          type="button"
          onClick={view.fitToWindow}
          className={TOOL_BUTTON_CLASS}
          aria-label={fitLabel}
          title={fitLabel}
        >
          <Maximize size={ICON_SIZE} />
        </button>
      )}
    </div>
  );
}
