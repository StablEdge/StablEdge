import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DocxBlock, DocxRun, DocxTableCell } from "../../../../generated/commands";
import { setDocxLineMeasurer, type LbMeasureRequest } from "../../linebreak/charMeasure";
import { DocxLayoutSettingsContext } from "../../linebreak/layoutSettings";
import { setDocxLineEngineEnabled } from "../../linebreak/paragraphLines";
import { readEditableText } from "../../ui/docxEditableText";
import type { DocxGridSpec } from "../../ui/docxLayout";
import { withEngineLineBreaksHidden } from "../../ui/docxLineText";
import { DocxTableBlock } from "../../ui/DocxTableBlock";
import { vMergeSpans } from "../../ui/docxTableCells";
import { commentTargetOfSelection } from "../../ui/review/docxSelectionTarget";

type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;
type TableModel = Extract<DocxBlock, { kind: "table" }>;
type RowModel = TableModel["rows"][number];

// 12pt = 16px；全角 1em、ASCII 0.5em。单元格内宽 4 个字（960 twips = 64px）。
const ASCII_RE = /^[\x20-\x7e]$/;
const fakeMeasurer = (requests: readonly LbMeasureRequest[]) =>
  requests.map((r) => (ASCII_RE.test(r.ch) ? 0.5 : 1) * r.font.sizePx);

function run(id: string, text: string): DocxRun {
  const style = {
    bold: false,
    italic: false,
    underline: false,
    fontFamily: "宋体",
    latinFontFamily: "Arial",
    color: "000000",
    sizeHalfPt: 24,
  };
  return { id, text, style } as DocxRun;
}

function paragraph(id: string, text: string, extra: object = {}): Paragraph {
  return {
    kind: "paragraph",
    id,
    text,
    runs: [run(`${id}-r`, text)],
    style: {
      align: "left",
      marginTopTwips: null,
      marginBottomTwips: null,
      lineTwips: null,
      lineRule: null,
      leftIndentTwips: null,
      rightIndentTwips: null,
      firstLineIndentTwips: null,
      ...extra,
    },
  } as Paragraph;
}

function cell(id: string, text: string, extra: object = {}): DocxTableCell {
  return {
    id,
    text,
    style: { widthTwips: 960 },
    paragraphs: [paragraph(`${id}-p`, text)],
    ...extra,
  } as DocxTableCell;
}

function tableOf(rows: RowModel[], extra: object = {}): TableModel {
  return { kind: "table", id: "tbl", rows, ...extra } as TableModel;
}

function renderTable(
  block: TableModel,
  { grid = null, settings = {} }: { grid?: DocxGridSpec | null; settings?: object } = {},
) {
  return render(
    <DocxLayoutSettingsContext.Provider value={settings}>
      <div data-docx-page="">
        <DocxTableBlock
          block={block}
          sourceId="tbl"
          defaultFontFamily="宋体"
          grid={grid}
          cellLayout
        />
      </div>
    </DocxLayoutSettingsContext.Provider>,
  );
}

const TEXT = "一二三四五六七八九十";
const SIMPLE = tableOf([{ id: "r0", cells: [cell("c0", TEXT)] }]);

beforeEach(() => setDocxLineMeasurer(fakeMeasurer));
afterEach(() => {
  setDocxLineMeasurer(null);
  setDocxLineEngineEnabled(null);
});

describe("单元格段落走自算断行", () => {
  it("按单元格内宽断行；不是分页单元、不计块序号（复制引用不含单元格）", () => {
    const view = renderTable(SIMPLE);
    const para = view.container.querySelector<HTMLElement>('[data-docx-para-id="c0-p"]')!;
    expect(para.tagName).toBe("DIV");
    expect(para).toHaveAttribute("data-docx-line-engine", "on");
    expect(para).toHaveAttribute("data-docx-lines", "3");
    expect(para).not.toHaveAttribute("data-docx-block-id");
    expect(para).not.toHaveAttribute("data-docx-block-index");
    expect(para).not.toHaveAttribute("data-docx-unit");
    expect(readEditableText(para)).toBe(TEXT);
    // 复制：引擎换行在取文字时隐藏。
    const td = view.container.querySelector("td")!;
    const hidden = withEngineLineBreaksHidden(td, () =>
      Array.from(
        td.querySelectorAll<HTMLElement>("br[data-docx-line-break]"),
        (br) => br.style.display,
      ),
    );
    expect(hidden).toEqual(["none", "none"]);
  });

  it("单元格里的选区不生成批注目标（与改前一致）", () => {
    const view = renderTable(SIMPLE);
    const para = view.container.querySelector<HTMLElement>('[data-docx-para-id="c0-p"]')!;
    const range = document.createRange();
    range.selectNodeContents(para);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(commentTargetOfSelection(selection)).toBeNull();
  });

  it("开关关闭：与不走引擎的单元格 DOM 逐字一致", () => {
    setDocxLineEngineEnabled(false);
    const off = renderTable(SIMPLE).container.innerHTML;
    const legacy = render(
      <DocxLayoutSettingsContext.Provider value={{}}>
        <div data-docx-page="">
          <DocxTableBlock block={SIMPLE} sourceId="tbl" defaultFontFamily="宋体" />
        </div>
      </DocxLayoutSettingsContext.Provider>,
    ).container.innerHTML;
    expect(off).toBe(legacy);
    expect(off).not.toContain("data-docx-line");
  });

  it("没写的左右边距在引擎路径落 0，不用浏览器 td 缺省内边距", () => {
    const td = renderTable(SIMPLE).container.querySelector("td")!;
    expect(td).toHaveStyle({ paddingLeft: "0px", paddingRight: "0px" });
  });

  it("自动调整列宽的表格长词不断开，固定列宽逐字断开（y5）", () => {
    const word = tableOf([{ id: "r0", cells: [cell("c0", "ABCDEFGHIJ")] }]);
    const auto = renderTable(word).container.querySelector("[data-docx-para-id]")!;
    expect(auto).toHaveAttribute("data-docx-lines", "1");
    const fixed = renderTable({ ...word, layout: "fixed" } as TableModel).container.querySelector(
      "[data-docx-para-id]",
    )!;
    expect(fixed).toHaveAttribute("data-docx-lines", "2");
  });

  it("adjustLineHeightInTable 决定单元格行高是否吸附文档网格（y6–y8）", () => {
    const grid: DocxGridSpec = { pitchTwips: 400, type: "lines" };
    const lineHeightOf = (settings: object) =>
      renderTable(SIMPLE, { grid, settings }).container.querySelector<HTMLElement>(
        "[data-docx-para-id]",
      )!.style.lineHeight;
    expect(lineHeightOf({ adjustLineHeightInTable: true })).toBe("20pt");
    expect(lineHeightOf({})).not.toBe("20pt");
  });
});

describe("行高、垂直对齐与纵向合并", () => {
  it("exact 行：行高含下边框，首行另加上边框；内层固定高度裁掉，垂直对齐用 flex（y11）", () => {
    const border = { color: "000000", sizeEighthPt: 12, style: "single" };
    const exactCell = cell("c0", "一", {
      style: { widthTwips: 960, borderTop: border, borderBottom: border, verticalAlign: "center" },
    });
    const block = tableOf([
      { id: "r0", heightTwips: 600, heightRule: "exact", cells: [exactCell] } as RowModel,
    ]);
    const view = renderTable(block);
    const td = view.container.querySelector("td")!;
    // 600 twips = 40px；1.5pt 边框 = 2px。
    expect(td.style.height).toBe("42px");
    const box = td.querySelector<HTMLElement>('div[style*="overflow: hidden"]')!;
    expect(box.style.height).toBe("38px");
    expect(box.style.justifyContent).toBe("safe center");
  });

  it("atLeast 行按 vAlign 设 td 垂直对齐；hRule=auto 忽略行高", () => {
    const block = tableOf([
      {
        id: "r0",
        heightTwips: 600,
        cells: [cell("c0", "一", { style: { widthTwips: 960, verticalAlign: "bottom" } })],
      },
      { id: "r1", heightTwips: 600, heightRule: "auto", cells: [cell("c1", "二")] } as RowModel,
    ]);
    const tds = renderTable(block).container.querySelectorAll("td");
    expect(tds[0]).toHaveStyle({ verticalAlign: "bottom", height: "40px" });
    expect(tds[1]!.style.height).toBe("");
  });

  it("vMerge：restart 格 rowSpan 覆盖下方 continue 格（y13）", () => {
    const block = tableOf([
      { id: "r0", cells: [cell("a0", "甲", { vMerge: "restart" }), cell("b0", "乙")] },
      { id: "r1", cells: [cell("a1", "", { vMerge: "continue" }), cell("b1", "丙")] },
      { id: "r2", cells: [cell("a2", "丁"), cell("b2", "戊")] },
    ]);
    const view = renderTable(block);
    const rows = view.container.querySelectorAll("tr");
    expect(rows[0]!.querySelectorAll("td")[0]).toHaveAttribute("rowspan", "2");
    expect(rows[1]!.querySelectorAll("td")).toHaveLength(1);
    expect(rows[2]!.querySelectorAll("td")).toHaveLength(2);
  });

  it("vMergeSpans：按网格列对齐，片段首行的 continue 自成头格", () => {
    const spanCell = (id: string, gridSpan: number, vMerge?: string) =>
      cell(id, "", { gridSpan, ...(vMerge ? { vMerge } : {}) });
    const rows = [
      { id: "r0", cells: [spanCell("a", 1, "continue"), spanCell("b", 2, "restart")] },
      { id: "r1", cells: [spanCell("c", 1, "continue"), spanCell("d", 2, "continue")] },
      { id: "r2", cells: [spanCell("e", 2), spanCell("f", 1, "continue")] },
    ] as RowModel[];
    expect(vMergeSpans(rows)).toEqual([
      [2, 2],
      [0, 0],
      [1, 1],
    ]);
  });
});
