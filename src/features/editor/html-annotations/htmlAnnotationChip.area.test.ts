/** 框选注释的 chip 标签：`#n 区域`，有元素提示时带上提示的 tag。 */
import { describe, expect, it, vi } from "vitest";

const tMock = vi.hoisted(() =>
  vi.fn((key: string, options?: Record<string, unknown>) => `${key}|${JSON.stringify(options)}`),
);
vi.mock("../../../i18n/t", () => ({ tEditor: tMock }));

import { htmlAnnotationLabel } from "./htmlAnnotationChip";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";

describe("htmlAnnotationLabel · 框选", () => {
  it("点选元素：chipLabel 带 tag", () => {
    expect(htmlAnnotationLabel(sampleAnnotation({ id: 3, kind: "element", tag: "h1" }))).toBe(
      'htmlAnnotate.chipLabel|{"id":3,"tag":"h1"}',
    );
  });

  it("框选没有提示：chipLabelArea，不出现空 tag", () => {
    expect(htmlAnnotationLabel(sampleAnnotation({ id: 2, kind: "area", tag: "" }))).toBe(
      'htmlAnnotate.chipLabelArea|{"id":2}',
    );
  });

  it("框选有提示：chipLabelAreaHint 带提示 tag", () => {
    expect(htmlAnnotationLabel(sampleAnnotation({ id: 2, kind: "area", tag: "div" }))).toBe(
      'htmlAnnotate.chipLabelAreaHint|{"id":2,"tag":"div"}',
    );
  });
});
