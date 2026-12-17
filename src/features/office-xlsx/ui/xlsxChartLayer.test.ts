import { describe, expect, it } from "vitest";
import { chartPlacements } from "./xlsxGridUtils";
import type { XlsxChart } from "../model/xlsxModel";

function chartWithAnchor(anchor: XlsxChart["anchor"]): XlsxChart {
  return { kind: "bar", title: null, categories: [], series: [], anchor };
}

describe("chartPlacements", () => {
  it("converts a one-cell anchor with explicit size into pixel bounds", () => {
    const [placement] = chartPlacements(
      [
        chartWithAnchor({
          col: 2,
          colOffPx: 5,
          row: 1,
          rowOffPx: 3,
          widthPx: 480,
          heightPx: 300,
        }),
      ],
      [100, 100, 100],
      [20, 20],
      40,
      24,
    );
    expect(placement).toMatchObject({
      left: 40 + 200 + 5,
      top: 24 + 20 + 3,
      width: 480,
      height: 300,
    });
  });

  it("uses the to-anchor when present", () => {
    const [placement] = chartPlacements(
      [
        chartWithAnchor({
          col: 0,
          colOffPx: 0,
          row: 0,
          rowOffPx: 0,
          widthPx: null,
          heightPx: null,
          toCol: 2,
          toColOffPx: 10,
          toRow: 1,
          toRowOffPx: 200,
        }),
      ],
      [100, 100, 100],
      [20, 20],
      0,
      0,
    );
    expect(placement).toMatchObject({ left: 0, top: 0, width: 210, height: 220 });
  });

  it("falls back to default sizes for columns beyond the parsed list", () => {
    const [placement] = chartPlacements(
      [chartWithAnchor({ col: 5, colOffPx: 0, row: 0, rowOffPx: 0, widthPx: 200, heightPx: 100 })],
      [100],
      [20],
      0,
      0,
    );
    expect(placement?.left).toBe(100 + 4 * 120);
  });
});
