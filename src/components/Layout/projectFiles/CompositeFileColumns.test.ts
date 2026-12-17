import { describe, expect, it } from "vitest";

import {
  COMPOSITE_SECTION_MIN_HEIGHT,
  fitSectionHeights,
  resizeSectionPair,
} from "./compositeColumnSizing";
import { transferBytesLabel, transferPercent } from "./useCompositeFileTransfer";

describe("CompositeFileSections resize", () => {
  it("拖拽时保持上下相邻分区总高度不变", () => {
    expect(resizeSectionPair(300, 300, 40)).toEqual([340, 260]);
    expect(resizeSectionPair(300, 300, -50)).toEqual([250, 350]);
  });

  it("不会把任一项目分区压缩到最小高度以下", () => {
    expect(resizeSectionPair(300, 300, 500)).toEqual([
      600 - COMPOSITE_SECTION_MIN_HEIGHT,
      COMPOSITE_SECTION_MIN_HEIGHT,
    ]);
    expect(resizeSectionPair(300, 300, -500)).toEqual([
      COMPOSITE_SECTION_MIN_HEIGHT,
      600 - COMPOSITE_SECTION_MIN_HEIGHT,
    ]);
  });

  it("工作区尺寸变化后按现有比例重新填满全部高度", () => {
    const fitted = fitSectionHeights(["desktop", "api"], { desktop: 300, api: 200 }, 1000);
    expect(fitted).toEqual({ desktop: 600, api: 400 });
    expect(Object.values(fitted).reduce((sum, value) => sum + value, 0)).toBe(1000);
  });

  it("空间不足时保持最小高度并交给外层滚动", () => {
    expect(fitSectionHeights(["a", "b"], { a: 300, b: 300 }, 200)).toEqual({
      a: COMPOSITE_SECTION_MIN_HEIGHT,
      b: COMPOSITE_SECTION_MIN_HEIGHT,
    });
  });
});

describe("Composite file transfer progress", () => {
  const progress = {
    transfer_id: "transfer-1",
    phase: "transferring" as const,
    total_bytes: 1024,
    transferred_bytes: 512,
    total_files: 2,
    transferred_files: 1,
    current_path: "a.bin",
  };

  it("按已传字节计算并限制百分比", () => {
    expect(transferPercent(progress)).toBe(50);
    expect(transferPercent({ ...progress, transferred_bytes: 2048 })).toBe(100);
  });

  it("同时展示已传大小和总大小", () => {
    expect(transferBytesLabel(progress)).toBe("512 B / 1.0 KB");
  });
});
