/**
 * Canvas 底栏右端的缩放控件（A.8「11-19 16:3x」）：缩小、缩放条、放大、百分比（点一下回到 100%）。
 * 缩放条照 Excel：左半段 10%～100%，右半段 100%～400%，靠近中点吸附 100%。按钮按档位走（与 Ctrl+滚轮同一套档位）。
 */
import { Minus, Plus } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import {
  XLSX_ZOOM_DEFAULT,
  XLSX_ZOOM_MAX,
  XLSX_ZOOM_MIN,
  XLSX_ZOOM_SLIDER_STEP,
} from "./constants";
import { sliderToZoom, stepZoom, zoomPercent, zoomToSlider } from "./zoomSteps";

export type XlsxZoomControlProps = {
  zoom: number;
  onZoom(next: number): void;
};

const BUTTON =
  "inline-flex h-6 min-w-6 items-center justify-center rounded px-1 text-caption text-fg-muted hover:bg-surface-hover disabled:opacity-40";

export function XlsxZoomControl({ zoom, onZoom }: XlsxZoomControlProps) {
  const { t } = useTranslation("editor");
  const percent = zoomPercent(zoom);
  return (
    <div
      className="flex items-center gap-1"
      role="group"
      aria-label={t("office.xlsxPolish.zoom.group")}
    >
      <button
        type="button"
        className={BUTTON}
        aria-label={t("office.xlsxPolish.zoom.out")}
        title={t("office.xlsxPolish.zoom.out")}
        disabled={zoom <= XLSX_ZOOM_MIN}
        onClick={() => onZoom(stepZoom(zoom, -1))}
      >
        <Minus size={12} aria-hidden />
      </button>
      <input
        type="range"
        className="w-24"
        min={0}
        max={1}
        step={XLSX_ZOOM_SLIDER_STEP}
        value={zoomToSlider(zoom)}
        aria-label={t("office.xlsxPolish.zoom.slider")}
        aria-valuetext={t("office.xlsxPolish.zoom.percent", { percent })}
        onChange={(e) => onZoom(sliderToZoom(Number(e.currentTarget.value)))}
      />
      <button
        type="button"
        className={BUTTON}
        aria-label={t("office.xlsxPolish.zoom.in")}
        title={t("office.xlsxPolish.zoom.in")}
        disabled={zoom >= XLSX_ZOOM_MAX}
        onClick={() => onZoom(stepZoom(zoom, 1))}
      >
        <Plus size={12} aria-hidden />
      </button>
      <button
        type="button"
        className={`${BUTTON} w-12 tabular-nums`}
        title={t("office.xlsxPolish.zoom.reset")}
        aria-label={t("office.xlsxPolish.zoom.resetWithValue", { percent })}
        disabled={zoom === XLSX_ZOOM_DEFAULT}
        onClick={() => onZoom(XLSX_ZOOM_DEFAULT)}
      >
        {t("office.xlsxPolish.zoom.percent", { percent })}
      </button>
    </div>
  );
}
