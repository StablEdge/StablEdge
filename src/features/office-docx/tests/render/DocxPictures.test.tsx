import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type {
  DocxAnchor,
  DocxBlock,
  DocxImage,
  DocxRun,
  DocxTableCell,
} from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { readEditableText } from "../../ui/docxEditableText";
import { DocxImageContext, docxImageMap } from "../../ui/docxImageContext";
import { DocxPageAnchors } from "../../ui/DocxPageAnchors";
import { DocxTableBlock } from "../../ui/DocxTableBlock";
import {
  paragraph,
  paragraphElement,
  renderWithReview,
  rev,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: { format?: string }) =>
    options?.format ? `${key}:${options.format}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const EMU_PER_PX = 9525;
const IMAGES: DocxImage[] = [
  {
    id: "img0",
    relationshipId: "rPng",
    path: "word/media/a.png",
    dataBase64: "iVBORw0K",
    mime: "image/png",
    drawable: true,
  },
  {
    id: "img1",
    relationshipId: "rEmf",
    path: "word/media/b.emf",
    dataBase64: "AQAAAA",
    mime: "image/x-emf",
    drawable: false,
  },
];

function withImages(ui: ReactElement) {
  return <DocxImageContext.Provider value={docxImageMap(IMAGES)}>{ui}</DocxImageContext.Provider>;
}

function imageRun(id: string, relationshipId: string, extra: Partial<DocxRun> = {}): DocxRun {
  const images = [{ relationshipId, widthEmu: 120 * EMU_PER_PX, heightEmu: 80 * EMU_PER_PX }];
  return { ...run(id, ""), ...extra, images } as DocxRun;
}

function imageAnchor(wrap: string, extra: Partial<DocxAnchor> = {}): DocxAnchor {
  return {
    id: "p1-a0",
    kind: "image",
    wrap,
    behindDoc: false,
    widthEmu: 200 * EMU_PER_PX,
    heightEmu: 100 * EMU_PER_PX,
    horizontal: { relativeFrom: "column", offsetEmu: 30 * EMU_PER_PX, align: null },
    vertical: { relativeFrom: "paragraph", offsetEmu: 10 * EMU_PER_PX, align: null },
    insetsEmu: null,
    fillColor: null,
    lineColor: null,
    lineWidthEmu: null,
    distEmu: { left: 0, top: 0, right: 5 * EMU_PER_PX, bottom: 6 * EMU_PER_PX },
    blocks: [],
    relationshipId: "rPng",
    ...extra,
  };
}

const anchored = (anchor: DocxAnchor) =>
  ({ ...paragraph("p1", [run("r1", "正文")]), anchors: [anchor] }) as Extract<
    DocxBlock,
    { kind: "paragraph" }
  >;

describe("内嵌图片", () => {
  it("在 run 里按版式尺寸画 <img>，MIME 取魔数判定的值", () => {
    const block = paragraph("p1", [run("r1", "前"), imageRun("r2", "rPng"), run("r3", "后")]);
    const view = render(withImages(paragraphElement(block)));
    const img = view.container.querySelector<HTMLImageElement>("img[data-docx-image='rPng']")!;
    expect(img.getAttribute("src")).toBe("data:image/png;base64,iVBORw0K");
    expect(img).toHaveStyle({ width: "120px", height: "80px" });
    expect(readEditableText(view.container.querySelector("p")!)).toBe("前后");
  });

  it("浏览器画不了的格式画同尺寸占位框，占位文字不是 DOM 文字", () => {
    const block = paragraph("p1", [imageRun("r1", "rEmf")]);
    const view = render(withImages(paragraphElement(block)));
    const box = view.container.querySelector<HTMLElement>("[data-docx-image-placeholder]")!;
    expect(box).toHaveStyle({ width: "120px", height: "80px" });
    expect(box.getAttribute("data-label")).toBe("office.docx.imageUnsupported:EMF");
    expect(box.textContent).toBe("");
    // 只有图片的段落不是空段：不出现空段占位。
    expect(view.container.querySelector("p")!.textContent).not.toContain("\u00a0");
  });

  it("最终版不显示被删 run 里的图片，带标记视图显示", () => {
    const block = paragraph("p1", [
      run("r1", "字"),
      imageRun("r2", "rPng", { revision: rev("del") }),
    ]);
    const finalView = renderWithReview(withImages(paragraphElement(block)), DOCX_REVIEW_VIEW.FINAL);
    expect(finalView.container.querySelector("img")).toBeNull();
    const markup = renderWithReview(withImages(paragraphElement(block)), DOCX_REVIEW_VIEW.MARKUP);
    expect(markup.container.querySelector("img")).not.toBeNull();
  });

  it("表格单元格里只有图片的段落也画图片（不当空段）", () => {
    const cellPara = paragraph("tbl0-r0c0-p0", [imageRun("r1", "rPng")]);
    const cell = { id: "tbl0-r0c0", text: "", style: {}, paragraphs: [cellPara] } as DocxTableCell;
    const table: Extract<DocxBlock, { kind: "table" }> = {
      kind: "table",
      id: "tbl0",
      rows: [{ id: "tbl0-r0", cells: [cell] }],
    };
    const view = render(
      withImages(<DocxTableBlock block={table} sourceId="tbl0" defaultFontFamily={null} />),
    );
    expect(view.container.querySelector("img[data-docx-image='rPng']")).toHaveStyle({
      width: "120px",
      height: "80px",
    });
  });
});

describe("浮动图片按环绕方式占位", () => {
  it("上下型：段首块级占位到图片底边 + 下方距离，图片画在页面层", () => {
    const block = anchored(imageAnchor("topAndBottom"));
    const view = render(withImages(paragraphElement(block)));
    const space = view.container.querySelector<HTMLElement>("[data-docx-anchor-space]")!;
    expect(space).toHaveStyle({ display: "block", height: "116px" });
    expect(view.container.querySelector("img")).toBeNull();
    const geometry = {
      pageWidth: 800,
      pageHeight: 1100,
      paddingTop: 100,
      paddingRight: 90,
      paddingBottom: 100,
      paddingLeft: 120,
    };
    const layer = render(
      withImages(
        <DocxPageAnchors
          items={[{ block, clip: null }]}
          geometry={geometry}
          defaultFontFamily={null}
        />,
      ),
    );
    const frame = layer.container.querySelector<HTMLElement>("[data-docx-anchor='p1-a0']")!;
    expect(frame).toHaveStyle({ left: "150px", width: "200px", height: "100px" });
    expect(frame.querySelector("img")).not.toBeNull();
  });

  it("四周型：图片在段落里向左浮动，不进页面层；浮于文字上方的不占位", () => {
    const square = anchored(imageAnchor("square"));
    const view = render(withImages(paragraphElement(square)));
    const float = view.container.querySelector<HTMLElement>("p [data-docx-anchor='p1-a0']")!;
    expect(float).toHaveStyle({
      float: "left",
      width: "200px",
      marginLeft: "30px",
      marginTop: "10px",
      marginRight: "5px",
    });
    expect(readEditableText(view.container.querySelector("p")!)).toBe("正文");
    const geometry = {
      pageWidth: 800,
      pageHeight: 1100,
      paddingTop: 100,
      paddingRight: 90,
      paddingBottom: 100,
      paddingLeft: 120,
    };
    const layer = render(
      withImages(
        <DocxPageAnchors
          items={[{ block: square, clip: null }]}
          geometry={geometry}
          defaultFontFamily={null}
        />,
      ),
    );
    expect(layer.container.querySelector("[data-docx-anchor]")).toBeNull();

    const none = render(
      withImages(paragraphElement(anchored(imageAnchor("none", { behindDoc: true })))),
    );
    expect(none.container.querySelector("[data-docx-anchor], [data-docx-anchor-space]")).toBeNull();
  });
});
