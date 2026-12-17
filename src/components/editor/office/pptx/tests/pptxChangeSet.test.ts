import { describe, expect, it } from "vitest";
import { buildPptxChangeSet, diffPptxModel, diffPptxModelGranular } from "../editing/pptxChangeSet";
import { PPTX_ALIGN, PPTX_ANCHOR, type PptxAlign } from "../constants";
import type { PptxModel, PptxRunStyle, PptxTextShape } from "../model/pptxModel";
import type { PptxTableShape } from "../model/pptxTable";

function style(over: Partial<PptxRunStyle> = {}): PptxRunStyle {
  return {
    fontFamily: "Calibri",
    fontSizeHpt: 1800,
    bold: false,
    italic: false,
    underline: false,
    colorHex: "#000000",
    shadow: null,
    ...over,
  };
}

function shape(
  shapeId: string,
  lines: string[],
  over: { align?: PptxAlign; runStyle?: Partial<PptxRunStyle> } = {},
): PptxTextShape {
  return {
    shapeId,
    name: `name-${shapeId}`,
    xEmu: 0,
    yEmu: 0,
    cxEmu: 100,
    cyEmu: 100,
    anchor: PPTX_ANCHOR.TOP,
    fillHex: null,
    fillColor: null,
    gradient: null,
    line: null,
    geometry: null,
    transform: { rotationDeg: 0, flipH: false, flipV: false },
    shadow: null,
    effects: null,
    groupKey: null,
    groupEffects: null,
    textInsets: { leftEmu: 0, rightEmu: 0, topEmu: 0, bottomEmu: 0 },
    wrap: "square",
    autofit: null,
    paragraphs: lines.map((text, i) => ({
      id: `${shapeId}-p${i}`,
      align: over.align ?? PPTX_ALIGN.LEFT,
      bullet: false,
      bulletColorHex: null,
      metrics: {
        marginLeftEmu: null,
        indentEmu: null,
        spaceBeforePct: null,
        spaceBeforePt: null,
        spaceAfterPct: null,
        spaceAfterPt: null,
        lineSpacingPct: null,
        lineSpacingPt: null,
      },
      runs: [{ id: `${shapeId}-p${i}-r0`, text, style: style(over.runStyle) }],
    })),
  };
}

function model(shapes: PptxTextShape[], tables: PptxTableShape[] = []): PptxModel {
  return {
    slideWidthEmu: 12192000,
    slideHeightEmu: 6858000,
    slides: [
      {
        index: 0,
        partName: "ppt/slides/slide1.xml",
        graphics: [],
        shapes,
        images: [],
        tables,
        charts: [],
        background: null,
      },
    ],
    theme: { colors: { dk1: "#000000", lt1: "#ffffff" }, majorLatin: null, minorLatin: null },
  };
}

/** 单格单段表格，单元格段落 id 沿用解析约定 `<tbl>-r<行>c<列>-p<段>`。 */
function oneCellTable(tableId: string, text: string): PptxTableShape {
  const pid = `${tableId}-r0c0-p0`;
  return {
    shapeId: tableId,
    name: `tbl-${tableId}`,
    xEmu: 0,
    yEmu: 0,
    cxEmu: 1000,
    cyEmu: 500,
    colWidthsEmu: [1000],
    rowHeightsEmu: [500],
    rows: [
      [
        {
          id: `${tableId}-r0c0`,
          colSpan: 1,
          rowSpan: 1,
          merged: false,
          fillColor: null,
          borders: { left: null, right: null, top: null, bottom: null },
          insets: { leftEmu: 0, rightEmu: 0, topEmu: 0, bottomEmu: 0 },
          anchor: PPTX_ANCHOR.TOP,
          paragraphs: [
            {
              id: pid,
              align: PPTX_ALIGN.LEFT,
              bullet: false,
              bulletColorHex: null,
              metrics: {
                marginLeftEmu: null,
                indentEmu: null,
                spaceBeforePct: null,
                spaceBeforePt: null,
                spaceAfterPct: null,
                spaceAfterPt: null,
                lineSpacingPct: null,
                lineSpacingPt: null,
              },
              runs: [{ id: `${pid}-r0`, text, style: style() }],
            },
          ],
        },
      ],
    ],
  };
}

describe("pptxChangeSet", () => {
  it("emits a replace-text op for changed shape text", () => {
    const original = model([shape("1", ["title"]), shape("2", ["body"])]);
    const current = model([shape("1", ["title"]), shape("2", ["edited body"])]);
    expect(diffPptxModel(original, current)).toEqual([
      { kind: "pptx_replace_text", slide_index: 0, shape_id: "2", text: "edited body" },
    ]);
  });

  it("joins multi-paragraph text with newline when diffing", () => {
    const original = model([shape("1", ["a", "b"])]);
    const current = model([shape("1", ["a", "B"])]);
    expect(diffPptxModel(original, current)).toEqual([
      { kind: "pptx_replace_text", slide_index: 0, shape_id: "1", text: "a\nB" },
    ]);
  });

  it("emits a set-shape-style op for changed run style", () => {
    const original = model([shape("1", ["x"], { runStyle: { bold: false } })]);
    const current = model([shape("1", ["x"], { runStyle: { bold: true } })]);
    expect(diffPptxModel(original, current)).toEqual([
      {
        kind: "pptx_set_shape_style",
        slide_index: 0,
        shape_id: "1",
        font_family: "Calibri",
        font_size_hpt: 1800,
        bold: true,
        italic: false,
        underline: false,
        color_hex: "#000000",
        align: "l",
      },
    ]);
  });

  it("emits a style op when paragraph alignment changes", () => {
    const original = model([shape("1", ["x"], { align: PPTX_ALIGN.LEFT })]);
    const current = model([shape("1", ["x"], { align: PPTX_ALIGN.CENTER })]);
    const ops = diffPptxModel(original, current);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: "pptx_set_shape_style", align: "ctr" });
  });

  it("returns empty change set when nothing changed", () => {
    const original = model([shape("1", ["same"])]);
    const current = model([shape("1", ["same"])]);
    expect(buildPptxChangeSet(original, current)).toEqual({ doc_kind: "pptx", ops: [] });
  });
});

describe("diffPptxModelGranular", () => {
  it("emits a replace-paragraph-text op for the changed paragraph only", () => {
    const original = model([shape("1", ["a", "b"])]);
    const current = model([shape("1", ["a", "B"])]);
    expect(diffPptxModelGranular(original, current)).toEqual([
      {
        kind: "pptx_replace_paragraph_text",
        slide_index: 0,
        shape_id: "1",
        paragraph_id: "1-p1",
        text: "B",
      },
    ]);
  });

  it("emits a set-run-style op for a changed run", () => {
    const original = model([shape("1", ["x"], { runStyle: { bold: false } })]);
    const current = model([shape("1", ["x"], { runStyle: { bold: true } })]);
    expect(diffPptxModelGranular(original, current)).toEqual([
      {
        kind: "pptx_set_run_style",
        slide_index: 0,
        shape_id: "1",
        paragraph_id: "1-p0",
        run_id: "1-p0-r0",
        font_family: "Calibri",
        font_size_hpt: 1800,
        bold: true,
        italic: false,
        underline: false,
        color_hex: "#000000",
      },
    ]);
  });

  it("emits a set-paragraph-style op when alignment changes", () => {
    const original = model([shape("1", ["x"], { align: PPTX_ALIGN.LEFT })]);
    const current = model([shape("1", ["x"], { align: PPTX_ALIGN.CENTER })]);
    expect(diffPptxModelGranular(original, current)).toEqual([
      {
        kind: "pptx_set_paragraph_style",
        slide_index: 0,
        shape_id: "1",
        paragraph_id: "1-p0",
        align: "ctr",
      },
    ]);
  });

  it("emits a replace-paragraph-text op for a changed table cell", () => {
    const original = model([], [oneCellTable("9", "old")]);
    const current = model([], [oneCellTable("9", "new")]);
    expect(diffPptxModelGranular(original, current)).toEqual([
      {
        kind: "pptx_replace_paragraph_text",
        slide_index: 0,
        shape_id: "9",
        paragraph_id: "9-r0c0-p0",
        text: "new",
      },
    ]);
  });

  it("emits no op when a table cell is unchanged", () => {
    const original = model([], [oneCellTable("9", "same")]);
    const current = model([], [oneCellTable("9", "same")]);
    expect(diffPptxModelGranular(original, current)).toEqual([]);
  });

  it("detects a style change on a non-first paragraph (shape-level diff misses this)", () => {
    const original = model([shape("1", ["title", "body"])]);
    const current: PptxModel = {
      ...original,
      slides: original.slides.map((slide) => ({
        ...slide,
        shapes: slide.shapes.map((sh) => ({
          ...sh,
          paragraphs: sh.paragraphs.map((p, i) =>
            i !== 1
              ? p
              : { ...p, runs: p.runs.map((r) => ({ ...r, style: { ...r.style, bold: true } })) },
          ),
        })),
      })),
    };
    const ops = diffPptxModelGranular(original, current);
    expect(ops).toEqual([
      {
        kind: "pptx_set_run_style",
        slide_index: 0,
        shape_id: "1",
        paragraph_id: "1-p1",
        run_id: "1-p1-r0",
        font_family: "Calibri",
        font_size_hpt: 1800,
        bold: true,
        italic: false,
        underline: false,
        color_hex: "#000000",
      },
    ]);
    // shape-level diff只看首段，遗漏第二段变化
    expect(diffPptxModel(original, current)).toEqual([]);
  });
});
