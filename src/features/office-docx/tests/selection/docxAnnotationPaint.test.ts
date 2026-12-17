/**
 * 标注高亮：按颜色各一层 CSS Highlight，分屏多份文档按 owner 合并，优先级低于查找和选区；
 * 某份文档清掉后只剩其他文档的，全清后图层删除。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AnnotationColor } from "../../../editor/markdown-annotations/constants";
import {
  clearDocxAnnotationPaint,
  DOCX_ANNOTATION_HIGHLIGHT_PREFIX,
  paintDocxAnnotations,
} from "../../selection/docxAnnotationPaint";
import { DOCX_SELECTION_PRIORITY } from "../../selection/docxSelectionTypes";

class FakeHighlight {
  priority = -1;
  readonly ranges: unknown[];
  constructor(...ranges: unknown[]) {
    this.ranges = ranges;
  }
}

let layers: Map<string, FakeHighlight>;

const fakeRange = (name: string) => ({ name }) as unknown as Range;
const byColor = (entries: [AnnotationColor, Range[]][]) => new Map(entries);
const layer = (color: string) => layers.get(DOCX_ANNOTATION_HIGHLIGHT_PREFIX + color);

beforeEach(() => {
  layers = new Map();
  vi.stubGlobal("CSS", { highlights: layers });
  vi.stubGlobal("Highlight", FakeHighlight);
});

afterEach(() => {
  clearDocxAnnotationPaint("a");
  clearDocxAnnotationPaint("b");
  vi.unstubAllGlobals();
});

describe("docxAnnotationPaint", () => {
  it("one highlight layer per color, below the selection", () => {
    const y1 = fakeRange("y1");
    const y2 = fakeRange("y2");
    const b1 = fakeRange("b1");
    paintDocxAnnotations(
      "a",
      byColor([
        ["yellow", [y1, y2]],
        ["blue", [b1]],
      ]),
    );

    expect(layer("yellow")?.ranges).toEqual([y1, y2]);
    expect(layer("blue")?.ranges).toEqual([b1]);
    expect(layer("green")).toBeUndefined();
    expect(layer("red")).toBeUndefined();
    expect(layer("yellow")!.priority).toBeLessThan(DOCX_SELECTION_PRIORITY);
  });

  it("merges documents open side by side and keeps the others when one clears", () => {
    const a = fakeRange("a");
    const b = fakeRange("b");
    paintDocxAnnotations("a", byColor([["green", [a]]]));
    paintDocxAnnotations("b", byColor([["green", [b]]]));
    expect(layer("green")?.ranges).toEqual([a, b]);

    clearDocxAnnotationPaint("a");
    expect(layer("green")?.ranges).toEqual([b]);

    clearDocxAnnotationPaint("b");
    expect(layer("green")).toBeUndefined();
  });

  it("painting nothing clears that document's layers", () => {
    paintDocxAnnotations("a", byColor([["red", [fakeRange("r")]]]));
    paintDocxAnnotations("a", byColor([["red", []]]));
    expect(layer("red")).toBeUndefined();
  });
});
