import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DocxAnchor, DocxBlock, DocxTableCell } from "../../../../generated/commands";
import { anchorPagePosition, type DocxPageGeometry } from "../../ui/docxAnchorGeometry";
import { readEditableText } from "../../ui/docxEditableText";
import { DocxPageAnchors } from "../../ui/DocxPageAnchors";
import { DocxTableBlock } from "../../ui/DocxTableBlock";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const EMU_PER_PX = 9525;
const geometry: DocxPageGeometry = {
  pageWidth: 800,
  pageHeight: 1100,
  paddingTop: 100,
  paddingRight: 90,
  paddingBottom: 100,
  paddingLeft: 120,
};

function textBox(extra: Partial<DocxAnchor> = {}): DocxAnchor {
  return {
    id: "p1-a0",
    kind: "textBox",
    wrap: "none",
    behindDoc: false,
    widthEmu: 200 * EMU_PER_PX,
    heightEmu: 50 * EMU_PER_PX,
    horizontal: { relativeFrom: "column", offsetEmu: 10 * EMU_PER_PX, align: null },
    vertical: { relativeFrom: "paragraph", offsetEmu: 5 * EMU_PER_PX, align: null },
    insetsEmu: { left: 91440, top: 45720, right: 91440, bottom: 45720 },
    fillColor: "FFFFFF",
    lineColor: "000000",
    lineWidthEmu: 9525,
    blocks: [paragraph("p1-a0-p0", [run("p1-a0-p0-r0", "框内文字")])],
    ...extra,
  };
}

function anchoredParagraph(anchor: DocxAnchor) {
  return { ...paragraph("p1", [run("r1", "正文")]), anchors: [anchor] } as DocxBlock;
}

describe("anchorPagePosition", () => {
  it("offsets from the column / paragraph frame", () => {
    expect(anchorPagePosition(textBox(), geometry, 300)).toEqual({ left: 130, top: 305 });
  });

  it("offsets from the page and aligns inside margins", () => {
    const pageBox = textBox({
      horizontal: { relativeFrom: "page", offsetEmu: 40 * EMU_PER_PX, align: null },
      vertical: { relativeFrom: "page", offsetEmu: 60 * EMU_PER_PX, align: null },
    });
    expect(anchorPagePosition(pageBox, geometry, 300)).toEqual({ left: 40, top: 60 });
    const aligned = textBox({
      horizontal: { relativeFrom: "margin", offsetEmu: null, align: "center" },
      vertical: { relativeFrom: "margin", offsetEmu: null, align: "bottom" },
    });
    // 版心 x ∈ [120, 710]，宽 200 → 居中 left = 120 + (590 - 200) / 2；版心底 1000 - 高 50。
    expect(anchorPagePosition(aligned, geometry, 300)).toEqual({ left: 315, top: 950 });
  });
});

describe("DocxPageAnchors", () => {
  it("renders text boxes outside paragraphs, not as pagination units", () => {
    const block = anchoredParagraph(textBox());
    const view = render(
      <div style={{ position: "relative" }}>
        <DocxPageAnchors
          items={[{ block, clip: null }]}
          geometry={geometry}
          defaultFontFamily={null}
        />
      </div>,
    );
    const frame = view.container.querySelector<HTMLElement>("[data-docx-anchor='p1-a0']")!;
    expect(frame).toHaveStyle({
      position: "absolute",
      width: "200px",
      height: "50px",
      left: "130px",
    });
    expect(frame).toHaveTextContent("框内文字");
    const inner = frame.querySelector("p")!;
    expect(inner).not.toHaveAttribute("data-docx-unit");
    expect(inner).not.toHaveAttribute("data-docx-block-index");
    expect(inner).toHaveAttribute("contenteditable", "false");
  });

  it("shows anchors only with the first fragment of a split paragraph", () => {
    const block = anchoredParagraph(textBox());
    const clip = { offsetPx: 40, heightPx: 40, first: false, last: true };
    const view = render(
      <DocxPageAnchors items={[{ block, clip }]} geometry={geometry} defaultFontFamily={null} />,
    );
    expect(view.container.querySelector("[data-docx-anchor]")).toBeNull();
  });

  it("puts boxes behind text on a lower layer", () => {
    const block = anchoredParagraph(
      textBox({ behindDoc: true, fillColor: "none", lineColor: null }),
    );
    const view = render(
      <DocxPageAnchors
        items={[{ block, clip: null }]}
        geometry={geometry}
        defaultFontFamily={null}
      />,
    );
    const frame = view.container.querySelector<HTMLElement>("[data-docx-anchor]")!;
    expect(frame.style.zIndex).toBe("-1");
    expect(frame.style.border).toBe("");
    expect(frame.style.backgroundColor).toBe("");
  });
});

describe("nested tables in cells", () => {
  it("renders nested tables in document order without pagination units", () => {
    const inner: DocxBlock = {
      kind: "table",
      id: "tbl0-r0c0-tbl0",
      rows: [{ id: "tbl0-r0c0-tbl0-r0", cells: [{ id: "n1", text: "内层", style: {} }] }],
    };
    const before = paragraph("tbl0-r0c0-p0", [run("a", "前")]);
    const after = paragraph("tbl0-r0c0-p1", [run("b", "后")]);
    const cell = {
      id: "tbl0-r0c0",
      text: "前内层后",
      style: {},
      paragraphs: [before, after],
      blocks: [before, inner, after],
    } as DocxTableCell;
    const outer: Extract<DocxBlock, { kind: "table" }> = {
      kind: "table",
      id: "tbl0",
      rows: [{ id: "tbl0-r0", cells: [cell] }],
    };
    const view = render(<DocxTableBlock block={outer} sourceId="tbl0" defaultFontFamily={null} />);
    const outerTd = view.container.querySelector("td")!;
    expect(outerTd.textContent).toBe("前内层后");
    expect(outerTd.querySelector("table")).not.toBeNull();
    const units = Array.from(view.container.querySelectorAll("[data-docx-unit]"));
    expect(units.map((el) => el.getAttribute("data-docx-unit"))).toEqual(["t:tbl0:tbl0-r0"]);
  });

  it("renders text boxes anchored in cell paragraphs inside the cell", () => {
    const anchored = {
      ...paragraph("tbl0-r0c0-p0", [run("a", "格")]),
      anchors: [textBox({ id: "c-a0" })],
    };
    const cell = {
      id: "tbl0-r0c0",
      text: "格",
      style: {},
      paragraphs: [anchored],
    } as DocxTableCell;
    const outer: Extract<DocxBlock, { kind: "table" }> = {
      kind: "table",
      id: "tbl0",
      rows: [{ id: "tbl0-r0", cells: [cell] }],
    };
    const view = render(<DocxTableBlock block={outer} sourceId="tbl0" defaultFontFamily={null} />);
    const para = view.container.querySelector<HTMLElement>("[data-docx-para-id='tbl0-r0c0-p0']")!;
    expect(para).toHaveStyle({ position: "relative" });
    expect(para.querySelector("[data-docx-anchor='c-a0']")).toHaveStyle({
      left: "10px",
      top: "5px",
    });
  });
});

describe("readEditableText", () => {
  it("skips anchored objects", () => {
    const root = document.createElement("p");
    root.innerHTML = '甲<span data-docx-anchor="x">框</span>乙';
    expect(readEditableText(root)).toBe("甲乙");
  });
});
