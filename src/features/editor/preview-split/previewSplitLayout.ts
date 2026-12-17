import { canPreview } from "../../../components/editor/constants";
import type { FileEditorTab } from "../../../stores/editorStore";
import { FILE_VIEW_MODE, type FileViewMode } from "../../../stores/filePreviewModeStore";
import {
  PREVIEW_SPLIT_MIN_WIDTH,
  PREVIEW_SPLIT_PANE_MIN_PX,
  PREVIEW_SPLIT_RATIO_DEFAULT,
  PREVIEW_SPLIT_RATIO_MAX,
  PREVIEW_SPLIT_RATIO_MIN,
} from "./constants";

/**
 * 只有已读入内容、可预览的文本文件才能并排；加载中 / 延迟加载 / 出错 / 过大 / 插件编辑器
 * 仍走单个 `EditorBody` 的提示。
 */
export function canShowPreviewSplit(tab: FileEditorTab): boolean {
  return (
    tab.fileKind === "text" &&
    !tab.pluginEditor &&
    !tab.loading &&
    !tab.deferred &&
    !tab.error &&
    !tab.oversized &&
    canPreview(tab.path)
  );
}

/**
 * 实际是否并排：用户选了并排、但容器宽度不足时临时退成单栏，不改写用户的选择。
 * `width` 为 0 表示尚未测量（首帧 / 隐藏中），此时按用户选择渲染，避免闪一下单栏。
 */
export function effectivePreviewSplit(mode: FileViewMode, width: number): boolean {
  if (mode !== FILE_VIEW_MODE.SPLIT) return false;
  return !(width > 0 && width < PREVIEW_SPLIT_MIN_WIDTH);
}

/**
 * 比例夹到 0.2～0.8；已知容器宽度时再保证两栏都不窄于 {@link PREVIEW_SPLIT_PANE_MIN_PX}。
 * 非数值回落到默认比例。
 */
export function clampPreviewSplitRatio(ratio: number, width = 0): number {
  if (!Number.isFinite(ratio)) return PREVIEW_SPLIT_RATIO_DEFAULT;
  let min = PREVIEW_SPLIT_RATIO_MIN;
  let max = PREVIEW_SPLIT_RATIO_MAX;
  if (width > 0) {
    min = Math.max(min, PREVIEW_SPLIT_PANE_MIN_PX / width);
    max = Math.min(max, 1 - PREVIEW_SPLIT_PANE_MIN_PX / width);
  }
  // 容器窄到放不下两个最小栏：只能对半分（正常不会走到，窄于阈值已退成单栏）。
  if (min > max) return PREVIEW_SPLIT_RATIO_DEFAULT;
  return Math.min(max, Math.max(min, ratio));
}

/** 偏好库里的原始值 → 比例；缺失或不是数字时取默认，越界时夹回范围内。 */
export function parsePreviewSplitRatio(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return PREVIEW_SPLIT_RATIO_DEFAULT;
  return clampPreviewSplitRatio(Number(raw));
}
