/**
 * 涂抹马赛克笔触档的本机记忆：每次打开截图沿用上次选的档，没记过或值不认识时用中档。
 * 读写失败（存储不可用）只当没记过，不影响截图。
 */
import { STORAGE_KEY } from "../../platform/storage";
import { DEFAULT_MOSAIC_BRUSH, MOSAIC_BRUSH_OPTIONS, type MosaicBrush } from "./constants";

function isMosaicBrush(value: unknown): value is MosaicBrush {
  return MOSAIC_BRUSH_OPTIONS.some((option) => option.brush === value);
}

export function loadMosaicBrush(): MosaicBrush {
  try {
    const stored = localStorage.getItem(STORAGE_KEY.SE_SCREENSHOT_MOSAIC_BRUSH_V1);
    return isMosaicBrush(stored) ? stored : DEFAULT_MOSAIC_BRUSH;
  } catch {
    return DEFAULT_MOSAIC_BRUSH;
  }
}

export function saveMosaicBrush(brush: MosaicBrush): void {
  try {
    localStorage.setItem(STORAGE_KEY.SE_SCREENSHOT_MOSAIC_BRUSH_V1, brush);
  } catch {
    // 存储不可用：下次回到默认档。
  }
}

/** 档位的画笔直径（CSS 像素）。 */
export function brushDiameterCssPx(brush: MosaicBrush): number {
  const option = MOSAIC_BRUSH_OPTIONS.find((item) => item.brush === brush);
  return (option ?? MOSAIC_BRUSH_OPTIONS[1]).diameterCssPx;
}
