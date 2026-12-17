import { describe, expect, it, vi } from "vitest";

import type { XlsxCellStyle, XlsxCfHit, XlsxDxfStyle } from "../../../generated/commands";
import { BLOCK_PENDING, type XlsxCellRead } from "../data/blockCacheTypes";
import type { XlsxCfLookup } from "../data/blockCf";
import type { XlsxCanvasPalette } from "./canvasTheme";
import type { XlsxDrawSource } from "./drawCells";
import type { XlsxPaneView, XlsxViewport } from "./viewport";

// 每列 100、每行 20 CSS 像素，左上角在原点。
vi.mock("./viewport", () => ({
  toPaneRect: (
    _view: unknown,
    _pane: unknown,
    range: { r0: number; r1: number; c0: number; c1: number },
  ) => ({
    x: range.c0 * 100,
    y: range.r0 * 20,
    w: (range.c1 - range.c0 + 1) * 100,
    h: (range.r1 - range.r0 + 1) * 20,
  }),
}));

const {
  XLSX_CF_BAR_INSET_X_PX,
  XLSX_CF_BAR_INSET_Y_PX,
  autoTextColor,
  mergeCfStyle,
  paintDataBars,
  withCf,
} = await import("./paintCf");

const BASE: XlsxCellStyle = {
  wrapText: null,
  horizontalAlign: null,
  verticalAlign: null,
  bold: null,
  italic: true,
  underline: null,
  strike: null,
  fontFamily: null,
  fontSize: null,
  color: "#111111",
  backgroundColor: "#EEEEEE",
  border: null,
};
const DXFS: XlsxDxfStyle[] = [
  { bold: true, italic: null, color: "#9C0006", backgroundColor: "#FFC7CE" },
  { bold: null, italic: null, color: "#006100", backgroundColor: null },
];
const PALETTE = { drawCellFills: true, drawDataBars: true } as XlsxCanvasPalette;

function lookup(hits: XlsxCfHit[]): XlsxCfLookup {
  return { hitAt: (r, c) => hits.find((hit) => hit.r === r && hit.c === c) ?? null, dxfs: DXFS };
}

function source(cells: Record<string, XlsxCellRead>): XlsxDrawSource {
  return {
    cell: (row, col) => cells[`${row}:${col}`] ?? null,
    style: (id) => ({ ...BASE, fontSize: id }),
    defaultFont: { family: "Calibri", sizePt: 11 },
    showGridLines: true,
  };
}

describe("mergeCfStyle", () => {
  it("dxf 写了的项盖掉文件样式，没写的沿用", () => {
    expect(mergeCfStyle(BASE, DXFS[0], null)).toMatchObject({
      bold: true,
      italic: true,
      color: "#9C0006",
      backgroundColor: "#FFC7CE",
    });
  });

  it("色阶底色在没有 dxf 底色时生效；dxf 底色优先", () => {
    expect(mergeCfStyle(BASE, DXFS[1], "#63BE7B")).toMatchObject({
      color: "#006100",
      backgroundColor: "#63BE7B",
    });
    expect(mergeCfStyle(BASE, DXFS[0], "#63BE7B").backgroundColor).toBe("#FFC7CE");
    expect(mergeCfStyle(BASE, undefined, null)).toEqual(BASE);
  });

  it("文件和 dxf 都没写字色时，按条件格式底色取黑 / 白字（深色主题下也看得清）", () => {
    const auto = { ...BASE, color: null };
    expect(mergeCfStyle(auto, undefined, "#FFEB84").color).toBe("#000000");
    expect(mergeCfStyle(auto, undefined, "#1F3864").color).toBe("#FFFFFF");
    expect(mergeCfStyle(auto, DXFS[1], "#1F3864").color).toBe("#006100");
    expect(mergeCfStyle(auto, undefined, null).color).toBeNull();
    expect(autoTextColor("red")).toBeNull();
    expect(autoTextColor("#F8696B")).toBe("#000000");
  });
});

describe("withCf", () => {
  const cell = { c: 0, s: 3, t: "n" as const, v: "5", n: 5 };

  it("命中 dxf / fill 的格换成合成样式号，同样式同命中共用一个号", () => {
    const src = withCf(
      source({ "0:0": cell, "1:0": { ...cell }, "2:0": cell }),
      lookup([
        { r: 0, c: 0, dxf: 0 },
        { r: 1, c: 0, dxf: 0 },
        { r: 2, c: 0, fill: "#63BE7B" },
      ]),
      PALETTE,
    );
    const a = src.cell(0, 0);
    const b = src.cell(1, 0);
    const c = src.cell(2, 0);
    if (a === BLOCK_PENDING || b === BLOCK_PENDING || c === BLOCK_PENDING)
      throw new Error("pending");
    expect(a?.s).toBeLessThan(0);
    expect(b?.s).toBe(a?.s);
    expect(c?.s).not.toBe(a?.s);
    expect(a).toMatchObject({ v: "5", n: 5, t: "n" });
    expect(src.style(a?.s ?? 0)).toMatchObject({
      fontSize: 3,
      bold: true,
      backgroundColor: "#FFC7CE",
    });
    expect(src.style(c?.s ?? 0).backgroundColor).toBe("#63BE7B");
    expect(src.style(7)).toMatchObject({ fontSize: 7, backgroundColor: "#EEEEEE" });
  });

  it("没命中、只有数据条、块没到时原样返回", () => {
    const base = source({ "0:0": cell, "1:0": BLOCK_PENDING });
    const src = withCf(
      base,
      lookup([{ r: 0, c: 0, bar: { ratio: 0.5, color: "#638EC6" } }]),
      PALETTE,
    );
    expect(src.cell(0, 0)).toBe(cell);
    expect(src.cell(1, 0)).toBe(BLOCK_PENDING);
    expect(src.cell(5, 5)).toBeNull();
  });

  it("没有内容的格命中时补一个空格子（只画底色，不挡文字溢出）", () => {
    const src = withCf(source({}), lookup([{ r: 4, c: 2, fill: "#F8696B" }]), PALETTE);
    const read = src.cell(4, 2);
    if (read === BLOCK_PENDING || read === null) throw new Error("expected cell");
    expect(read).toMatchObject({ c: 2, t: "s", v: "" });
    expect(src.style(read.s)).toMatchObject({ fontSize: 0, backgroundColor: "#F8696B" });
  });

  it("drawDataBars=false（高对比）不挂数据条", () => {
    const off = withCf(source({}), lookup([]), { ...PALETTE, drawDataBars: false });
    expect(off.underlay).toBeUndefined();
    expect(typeof withCf(source({}), lookup([]), PALETTE).underlay).toBe("function");
  });
});

type Rect = [number, number, number, number];
function fakeCtx() {
  const rects: { rect: Rect; fill: unknown }[] = [];
  const gradients: { from: number; to: number; stops: [number, string][] }[] = [];
  const ctx = {
    fillStyle: "" as unknown,
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ rect: [x, y, w, h], fill: ctx.fillStyle });
    },
    createLinearGradient(x0: number, _y0: number, x1: number) {
      const gradient = { from: x0, to: x1, stops: [] as [number, string][] };
      gradients.push(gradient);
      return { addColorStop: (at: number, color: string) => gradient.stops.push([at, color]) };
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, rects, gradients };
}

function fakeView(zoom = 1): XlsxViewport {
  const merge = { r0: 2, r1: 2, c0: 0, c1: 1 };
  return {
    zoom,
    geometry: {
      isRowHidden: (r: number) => r === 3,
      isColHidden: () => false,
      mergeAt: (r: number, c: number) => (r === 2 && c <= 1 ? merge : null),
    },
  } as unknown as XlsxViewport;
}
const PANE = { rows: { r0: 0, r1: 3 }, cols: { c0: 0, c1: 1 } } as XlsxPaneView;

describe("paintDataBars", () => {
  it("靠左画，长度 = ratio × 去掉留边的格宽，往右渐隐", () => {
    const { ctx, rects, gradients } = fakeCtx();
    paintDataBars(
      ctx,
      fakeView(),
      PANE,
      lookup([{ r: 0, c: 1, bar: { ratio: 0.5, color: "#638EC6" } }]),
    );
    const x = 100 + XLSX_CF_BAR_INSET_X_PX;
    const width = (100 - XLSX_CF_BAR_INSET_X_PX * 2) * 0.5;
    expect(rects.map((item) => item.rect)).toEqual([
      [x, XLSX_CF_BAR_INSET_Y_PX, width, 20 - XLSX_CF_BAR_INSET_Y_PX * 2],
    ]);
    expect(gradients).toEqual([
      {
        from: x,
        to: x + width,
        stops: [
          [0, "#638EC6"],
          [1, "#638EC633"],
        ],
      },
    ]);
  });

  it("隐藏行不画；合并区只在左上格画、占整个合并区；ratio 超界夹到 0～1", () => {
    const { ctx, rects } = fakeCtx();
    const hits: XlsxCfHit[] = [
      { r: 2, c: 0, bar: { ratio: 2, color: "#638EC6" } },
      { r: 2, c: 1, bar: { ratio: 1, color: "#638EC6" } },
      { r: 3, c: 0, bar: { ratio: 1, color: "#638EC6" } },
      { r: 1, c: 0, bar: { ratio: -1, color: "#638EC6" } },
    ];
    paintDataBars(ctx, fakeView(), PANE, lookup(hits));
    expect(rects.map((item) => item.rect)).toEqual([
      [
        XLSX_CF_BAR_INSET_X_PX,
        40 + XLSX_CF_BAR_INSET_Y_PX,
        200 - XLSX_CF_BAR_INSET_X_PX * 2,
        20 - XLSX_CF_BAR_INSET_Y_PX * 2,
      ],
    ]);
  });

  it("留边随缩放；颜色不是 #RRGGBB 时用纯色", () => {
    const { ctx, rects, gradients } = fakeCtx();
    paintDataBars(
      ctx,
      fakeView(2),
      PANE,
      lookup([{ r: 0, c: 0, bar: { ratio: 1, color: "red" } }]),
    );
    expect(rects).toEqual([
      {
        rect: [
          XLSX_CF_BAR_INSET_X_PX * 2,
          XLSX_CF_BAR_INSET_Y_PX * 2,
          100 - XLSX_CF_BAR_INSET_X_PX * 4,
          20 - XLSX_CF_BAR_INSET_Y_PX * 4,
        ],
        fill: "red",
      },
    ]);
    expect(gradients).toEqual([]);
  });
});
