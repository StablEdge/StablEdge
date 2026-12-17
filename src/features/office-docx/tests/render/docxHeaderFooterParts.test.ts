import { describe, expect, it } from "vitest";

import type {
  DocxBlock,
  DocxHeaderFooterFrame,
  DocxHeaderFooterPart,
} from "../../../../generated/commands";
import { headerFooterFrameBox } from "../../ui/docxHeaderFooterFrames";
import {
  headerFooterPartView,
  resolvePageFields,
  type DocxPageNumbers,
} from "../../ui/docxHeaderFooterParts";

type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;
interface RunInput {
  text: string;
  field?: { kind: string; format?: string; continued?: boolean };
}

function paragraph(id: string, runs: RunInput[], extra: object = {}): DocxBlock {
  return {
    kind: "paragraph",
    id,
    text: runs.map((run) => run.text).join(""),
    runs: runs.map((run, index) => ({ id: `r${index}`, ...run })),
    style: {},
    ...extra,
  } as unknown as DocxBlock;
}

function part(blocks: DocxBlock[], frames: DocxHeaderFooterFrame[] = [], images: object[] = []) {
  return { kind: "footer", blocks, frames, images } as unknown as DocxHeaderFooterPart;
}

function textsOf(block: DocxBlock | undefined): string[] {
  return (block as Paragraph).runs.map((run) => run.text);
}

const NUMBERS: DocxPageNumbers = { page: 3, numPages: 12, sectionPages: 5, format: null };
const PAGE = { text: "1", field: { kind: "page" } };
// A4：纸宽 794、左右边距各 120（版心宽 554），上下边距各 96。
const GEOMETRY = {
  pageWidth: 794,
  pageHeight: 1123,
  paddingTop: 96,
  paddingRight: 120,
  paddingBottom: 96,
  paddingLeft: 120,
};

describe("页眉页脚里的页码域（WPS 实测 hf_fmt / hf_misc）", () => {
  it("PAGE / NUMPAGES / SECTIONPAGES 换成这一页的值，段落文字跟着变", () => {
    const blocks = [
      paragraph("hf0-p0", [
        { text: "第 " },
        PAGE,
        { text: " 页 / 共 " },
        { text: "1", field: { kind: "numPages" } },
        { text: " 页，本节 " },
        { text: "1", field: { kind: "sectionPages" } },
      ]),
    ];
    const [resolved] = resolvePageFields(blocks, NUMBERS);
    expect(textsOf(resolved)).toEqual(["第 ", "3", " 页 / 共 ", "12", " 页，本节 ", "5"]);
    expect((resolved as Paragraph).text).toBe("第 3 页 / 共 12 页，本节 5");
    // 原来的块不动（别的页还要用）。
    expect(textsOf(blocks[0])).toEqual(["第 ", "1", " 页 / 共 ", "1", " 页，本节 ", "1"]);
  });

  it("PAGE 没带格式开关跟节的页码格式，带了按开关；NUMPAGES / SECTIONPAGES 不跟节的格式", () => {
    const blocks = [
      paragraph("hf0-p0", [
        PAGE,
        { text: "1", field: { kind: "page", format: "decimal" } },
        { text: "1", field: { kind: "numPages" } },
        { text: "1", field: { kind: "numPages", format: "upperRoman" } },
        { text: "1", field: { kind: "sectionPages" } },
      ]),
    ];
    const [resolved] = resolvePageFields(blocks, { ...NUMBERS, format: "lowerRoman" });
    expect(textsOf(resolved)).toEqual(["iii", "3", "12", "XII", "5"]);
  });

  it("一个域的结果占了几个 run：只在第一个 run 上显示", () => {
    const blocks = [
      paragraph("hf0-p0", [
        { text: "1", field: { kind: "page" } },
        { text: "0", field: { kind: "page", continued: true } },
      ]),
    ];
    expect(textsOf(resolvePageFields(blocks, NUMBERS)[0])).toEqual(["3", ""]);
  });

  it("没有页码域、或值没变：返回原数组（同一页码的页共用排版缓存）", () => {
    const plain = [paragraph("hf0-p0", [{ text: "公司名称" }])];
    expect(resolvePageFields(plain, NUMBERS)).toBe(plain);
    const same = [paragraph("hf0-p0", [{ text: "3", field: { kind: "page" } }])];
    expect(resolvePageFields(same, NUMBERS)).toBe(same);
    const unknown = [paragraph("hf0-p0", [{ text: "x", field: { kind: "date" } }])];
    expect(resolvePageFields(unknown, NUMBERS)).toBe(unknown);
  });

  it("表格单元格、文本框里的页码域也换", () => {
    const cellParagraph = paragraph("hf0-t0-r0-c0-p0", [PAGE]);
    const table = {
      kind: "table",
      id: "hf0-t0",
      rows: [{ id: "r0", cells: [{ id: "c0", text: "1", paragraphs: [cellParagraph] }] }],
    } as unknown as DocxBlock;
    const boxed = paragraph("hf0-p1", [], {
      anchors: [{ id: "a0", kind: "textBox", blocks: [paragraph("hf0-a0-p0", [PAGE])] }],
    });
    const [resolvedTable, resolvedBoxed] = resolvePageFields([table, boxed], NUMBERS);
    const cell = (resolvedTable as Extract<DocxBlock, { kind: "table" }>).rows[0]!.cells[0]!;
    expect(textsOf(cell.paragraphs?.[0])).toEqual(["3"]);
    expect(textsOf((resolvedBoxed as Paragraph).anchors?.[0]?.blocks?.[0])).toEqual(["3"]);
  });
});

describe("页眉页脚部件的绘制数据（WPS 实测 hf_frame）", () => {
  const EMPTY = paragraph("hf0-p0", [{ text: "" }]);
  const centered: DocxHeaderFooterFrame = {
    before: 0,
    blocks: [paragraph("hf0-f0-p0", [PAGE])],
    vAnchor: "text",
    hAnchor: "margin",
    xAlign: "center",
    yTwips: 15,
    wrap: "around",
  };

  it("图文框不占流的高度，记在它后面那一块的序号上；用到了哪几种页码域", () => {
    const view = headerFooterPartView(part([EMPTY], [centered]));
    expect(view.blocks).toEqual([EMPTY]);
    expect(view.frames).toEqual([{ frame: centered, before: 0, fullWidth: false }]);
    expect(view.uses).toEqual({ page: true, numPages: false, sectionPages: false });
  });

  it("框在最后：记在流的末尾", () => {
    const view = headerFooterPartView(part([EMPTY], [{ ...centered, before: 1 }]));
    expect(view.frames.map((placed) => placed.before)).toEqual([1]);
    // 只有图文框、流里没有块的部件也有绘制数据。
    const alone = headerFooterPartView(part([], [centered]));
    expect(alone.blocks).toEqual([]);
    expect(alone.frames).toHaveLength(1);
  });

  it("没写宽度的多段框：后面还有段落时排进流里（把后面的挤到框下面），在最后时占满版心宽单画", () => {
    const first = paragraph("hf0-f0-p0", [{ text: "第一行" }]);
    const second = paragraph("hf0-f0-p1", [PAGE]);
    const two: DocxHeaderFooterFrame = { ...centered, blocks: [first, second] };
    const view = headerFooterPartView(part([EMPTY], [two]));
    expect(view.blocks.map((block) => block.id)).toEqual(["hf0-f0-p0", "hf0-f0-p1", "hf0-p0"]);
    expect(view.frames).toEqual([]);
    expect(view.uses.page).toBe(true);
    const after = headerFooterPartView(part([EMPTY], [{ ...two, before: 1 }]));
    expect(after.blocks).toEqual([EMPTY]);
    expect(after.frames).toEqual([{ frame: { ...two, before: 1 }, before: 1, fullWidth: true }]);
    // 写了宽度的多段框照常单画。
    const sized = headerFooterPartView(part([EMPTY], [{ ...two, widthTwips: 3000 }]));
    expect(sized.frames.map((placed) => placed.fullWidth)).toEqual([false]);
  });

  it("部件自己的图片按关系 id 取；同一个部件对象只算一次", () => {
    const source = part([EMPTY], [], [{ id: "hf0-img0", relationshipId: "rId1" }]);
    const view = headerFooterPartView(source);
    expect(view.images.get("rId1")?.id).toBe("hf0-img0");
    expect(headerFooterPartView(source)).toBe(view);
  });

  it("横向：版心内居中 / 靠右，相对纸的偏移；outside 奇数页靠右、偶数页靠左，inside 相反", () => {
    const place = (frame: Partial<DocxHeaderFooterFrame>, odd = true) =>
      headerFooterFrameBox(
        { frame: { ...centered, ...frame }, before: 0, fullWidth: false },
        GEOMETRY,
        odd,
        900,
      )!;
    expect(place({})).toMatchObject({ left: 397, shiftX: 0.5, width: null, lineWidth: 554 });
    expect(place({ xAlign: "right" })).toMatchObject({ left: 674, shiftX: 1 });
    // x = 1440 twips = 96px：相对版心左边；hAnchor=page 相对纸。
    expect(place({ xAlign: null, xTwips: 1440 })).toMatchObject({ left: 216, shiftX: 0 });
    expect(place({ xAlign: null, xTwips: 1440, hAnchor: "page" }).left).toBe(96);
    expect(place({ xAlign: "outside" }, true)).toMatchObject({ left: 674, shiftX: 1 });
    expect(place({ xAlign: "outside" }, false)).toMatchObject({ left: 120, shiftX: 0 });
    expect(place({ xAlign: "inside" }, true)).toMatchObject({ left: 120, shiftX: 0 });
    expect(place({ xAlign: "inside" }, false)).toMatchObject({ left: 674, shiftX: 1 });
    // 写了宽度按宽度；没写宽度的多段框占满版心宽。
    expect(place({ widthTwips: 1500 })).toMatchObject({ width: 100, lineWidth: 100 });
    expect(
      headerFooterFrameBox({ frame: centered, before: 1, fullWidth: true }, GEOMETRY, true, 900),
    ).toMatchObject({ width: 554 });
  });

  it("纵向：相对文字 = 后一段的顶 + y（可以是负数）；相对纸；相对页边距（没写 vAnchor 同它）", () => {
    const place = (frame: Partial<DocxHeaderFooterFrame>, flowTop: number | null = 900) =>
      headerFooterFrameBox(
        { frame: { ...centered, ...frame }, before: 0, fullWidth: false },
        GEOMETRY,
        true,
        flowTop,
      );
    expect(place({})).toMatchObject({ top: 901, shiftY: 0 });
    expect(place({ yTwips: -300 })).toMatchObject({ top: 880 });
    // 后一段的顶还没量到：先不画。
    expect(place({}, null)).toBeNull();
    expect(place({ vAnchor: "page", yTwips: 300 }, null)).toMatchObject({ top: 20 });
    expect(place({ vAnchor: "margin", yTwips: 300 }, null)).toMatchObject({ top: 116 });
    expect(place({ vAnchor: null, yTwips: 300 }, null)).toMatchObject({ top: 116 });
    // yAlign=bottom：框底贴下边距。
    expect(place({ vAnchor: "margin", yAlign: "bottom" }, null)).toMatchObject({
      top: 1027,
      shiftY: 1,
    });
    // 高度：exact 定高，atLeast 最小高。
    expect(place({ heightTwips: 600, heightRule: "exact" })).toMatchObject({
      height: 40,
      minHeight: null,
    });
    expect(place({ heightTwips: 600, heightRule: "atLeast" })).toMatchObject({
      height: null,
      minHeight: 40,
    });
  });
});
