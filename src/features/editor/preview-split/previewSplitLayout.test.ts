import { describe, expect, it } from "vitest";
import { EDITOR_TAB_DEFERRED } from "../../../components/editor/constants";
import { newFileTab } from "../../../stores/editorTabs";
import { FILE_VIEW_MODE } from "../../../stores/filePreviewModeStore";
import {
  PREVIEW_SPLIT_MIN_WIDTH,
  PREVIEW_SPLIT_PANE_MIN_PX,
  PREVIEW_SPLIT_RATIO_DEFAULT,
  PREVIEW_SPLIT_RATIO_MAX,
  PREVIEW_SPLIT_RATIO_MIN,
} from "./constants";
import {
  canShowPreviewSplit,
  clampPreviewSplitRatio,
  effectivePreviewSplit,
  parsePreviewSplitRatio,
} from "./previewSplitLayout";

describe("previewSplitLayout", () => {
  it("宽度为 0（尚未测量）时按用户选择并排", () => {
    expect(effectivePreviewSplit(FILE_VIEW_MODE.SPLIT, 0)).toBe(true);
  });

  it("低于阈值退成单栏，达到阈值恢复并排", () => {
    expect(effectivePreviewSplit(FILE_VIEW_MODE.SPLIT, PREVIEW_SPLIT_MIN_WIDTH - 1)).toBe(false);
    expect(effectivePreviewSplit(FILE_VIEW_MODE.SPLIT, PREVIEW_SPLIT_MIN_WIDTH)).toBe(true);
  });

  it("预览 / 源码模式永远不并排", () => {
    expect(effectivePreviewSplit(FILE_VIEW_MODE.PREVIEW, 2000)).toBe(false);
    expect(effectivePreviewSplit(FILE_VIEW_MODE.CODE, 2000)).toBe(false);
  });

  it("比例夹到 0.2～0.8", () => {
    expect(clampPreviewSplitRatio(0.05)).toBe(PREVIEW_SPLIT_RATIO_MIN);
    expect(clampPreviewSplitRatio(0.95)).toBe(PREVIEW_SPLIT_RATIO_MAX);
    expect(clampPreviewSplitRatio(0.6)).toBe(0.6);
  });

  it("已知宽度时保证每栏至少 280px", () => {
    const width = 700;
    expect(clampPreviewSplitRatio(0.2, width)).toBeCloseTo(PREVIEW_SPLIT_PANE_MIN_PX / width);
    expect(clampPreviewSplitRatio(0.8, width)).toBeCloseTo(1 - PREVIEW_SPLIT_PANE_MIN_PX / width);
    // 放不下两个最小栏时对半分。
    expect(clampPreviewSplitRatio(0.3, 500)).toBe(PREVIEW_SPLIT_RATIO_DEFAULT);
  });

  it("非法偏好值回落到 0.5，越界值夹回范围", () => {
    expect(parsePreviewSplitRatio(undefined)).toBe(PREVIEW_SPLIT_RATIO_DEFAULT);
    expect(parsePreviewSplitRatio("")).toBe(PREVIEW_SPLIT_RATIO_DEFAULT);
    expect(parsePreviewSplitRatio("abc")).toBe(PREVIEW_SPLIT_RATIO_DEFAULT);
    expect(parsePreviewSplitRatio("NaN")).toBe(PREVIEW_SPLIT_RATIO_DEFAULT);
    expect(parsePreviewSplitRatio("0.65")).toBe(0.65);
    expect(parsePreviewSplitRatio("3")).toBe(PREVIEW_SPLIT_RATIO_MAX);
  });

  it("只有已加载、可预览的文本文件才能并排", () => {
    const ready = { ...newFileTab("/ws/a.html"), loading: false };
    expect(canShowPreviewSplit(ready)).toBe(true);
    expect(canShowPreviewSplit({ ...newFileTab("/ws/a.md"), loading: false })).toBe(true);
    expect(canShowPreviewSplit({ ...newFileTab("/ws/a.csv"), loading: false })).toBe(true);
    expect(canShowPreviewSplit({ ...newFileTab("/ws/a.ts"), loading: false })).toBe(false);
    expect(canShowPreviewSplit({ ...ready, loading: true })).toBe(false);
    expect(canShowPreviewSplit({ ...ready, deferred: EDITOR_TAB_DEFERRED.AUTO })).toBe(false);
    expect(canShowPreviewSplit({ ...ready, error: "boom" })).toBe(false);
    expect(canShowPreviewSplit({ ...ready, oversized: true })).toBe(false);
  });
});
