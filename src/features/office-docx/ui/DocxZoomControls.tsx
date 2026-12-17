/** 编辑器工具条上的缩放：缩小、复位、放大和当前比例。从 DocxEditorBody 原样搬出。 */
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";

import { DOCX_ZOOM_MAX, DOCX_ZOOM_MIN, DOCX_ZOOM_STEP } from "../constants";

const BUTTON_CLASS = "rounded-md border border-line px-2 py-1 text-caption hover:bg-surface-hover";

function clampZoom(zoom: number): number {
  return Math.min(DOCX_ZOOM_MAX, Math.max(DOCX_ZOOM_MIN, zoom));
}

export function DocxZoomControls({
  zoom,
  onZoomChange,
}: {
  zoom: number;
  onZoomChange: Dispatch<SetStateAction<number>>;
}) {
  const { t } = useTranslation("editor");
  return (
    <>
      <button
        type="button"
        onClick={() => onZoomChange((z) => clampZoom(z - DOCX_ZOOM_STEP))}
        className={BUTTON_CLASS}
      >
        {t("office.docx.zoomOut")}
      </button>
      <button type="button" onClick={() => onZoomChange(1)} className={BUTTON_CLASS}>
        {t("office.docx.zoomReset")}
      </button>
      <button
        type="button"
        onClick={() => onZoomChange((z) => clampZoom(z + DOCX_ZOOM_STEP))}
        className={BUTTON_CLASS}
      >
        {t("office.docx.zoomIn")}
      </button>
      <span className="text-caption text-fg-muted">{Math.round(zoom * 100)}%</span>
    </>
  );
}
