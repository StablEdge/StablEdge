import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DocxBlock, DocxTableCell } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { DocxTableBlock } from "../../ui/DocxTableBlock";
import {
  comment,
  paragraph,
  PLAIN_RUN_STYLE,
  renderWithReview,
  rev,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

type TableModel = Extract<DocxBlock, { kind: "table" }>;

function table(cells: DocxTableCell[], rowExtra: Partial<TableModel["rows"][number]> = {}) {
  const block: TableModel = {
    kind: "table",
    id: "tbl1",
    rows: [{ id: "row1", cells, ...rowExtra }],
  };
  return <DocxTableBlock block={block} sourceId="tbl1" defaultFontFamily={null} />;
}

function runCell(): DocxTableCell {
  return {
    id: "c1",
    text: "粗体新\n第二段",
    style: { align: "left" },
    paragraphs: [
      paragraph("c1-p1", [
        run("c1-r1", "粗体", { style: { ...PLAIN_RUN_STYLE, bold: true } }),
        run("c1-r2", "新", { revision: rev("ins") }),
        run("c1-r3", "", { revision: rev("del"), deletedText: "旧" }),
      ]),
      paragraph("c1-p2", [run("c1-r4", "第二段", { commentIds: ["k1"] })], {
        style: { align: "center" },
      }),
    ],
  };
}

describe("table cells rendered by runs", () => {
  it("renders each cell paragraph with run styles and revisions", () => {
    const view = renderWithReview(table([runCell()]), DOCX_REVIEW_VIEW.MARKUP, {
      comments: [comment("k1")],
    });
    const td = view.container.querySelector("td")!;
    const paragraphs = td.querySelectorAll<HTMLElement>("[data-docx-para-id]");

    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[1]).toHaveStyle({ textAlign: "center" });
    expect(td.querySelector('[style*="font-weight: 700"]')).toHaveTextContent("粗体");
    expect(td.querySelector("ins")).toHaveTextContent("新");
    expect(td.querySelector("del")).toHaveTextContent("旧");
    expect(td.querySelector('[data-docx-comment-ids="k1"]')).toHaveTextContent("第二段");
    expect(paragraphs[0]).toHaveAttribute("data-docx-changed");
  });

  it("shows the final text in the final view and the original text in the original view", () => {
    const finalView = renderWithReview(table([runCell()]), DOCX_REVIEW_VIEW.FINAL);
    const finalTexts = Array.from(
      finalView.container.querySelectorAll("[data-docx-para-id]"),
      (node) => node.textContent,
    );
    expect(finalTexts.join("\n")).toBe(runCell().text);
    finalView.unmount();

    const original = renderWithReview(table([runCell()]), DOCX_REVIEW_VIEW.ORIGINAL);
    expect(original.container.querySelector("td")!.textContent).toBe("粗体旧第二段");
  });

  it("falls back to cell.text when paragraphs are missing or empty", () => {
    const view = render(
      table([
        { id: "a", text: "甲\t乙" },
        { id: "b", text: "丙", paragraphs: [] },
        { id: "c", text: "" },
      ]),
    );
    const cells = view.container.querySelectorAll("td");

    expect(cells[0]!.querySelector("[data-docx-tab]")).not.toBeNull();
    expect(cells[0]).toHaveTextContent("甲乙");
    expect(cells[1]!.textContent).toBe("丙");
    expect(cells[2]!.textContent).toBe("\u00a0");
    expect(view.container.querySelector("[data-docx-para-id]")).toBeNull();
  });

  it("keeps empty cell paragraphs one line tall", () => {
    const cell: DocxTableCell = { id: "e", text: "", paragraphs: [paragraph("e-p1", [])] };
    const view = render(table([cell]));
    expect(view.container.querySelector("[data-docx-para-id]")!.textContent).toBe("\u00a0");
  });

  it("flags rows with row or cell revisions for the change bar in markup only", () => {
    const markup = renderWithReview(
      table([{ id: "a", text: "行" }], { revision: rev("ins") }),
      DOCX_REVIEW_VIEW.MARKUP,
    );
    expect(markup.container.querySelector("tr")).toHaveAttribute("data-docx-changed");
    markup.unmount();

    const final = renderWithReview(
      table([{ id: "a", text: "行", revision: { kind: "cellIns", id: "9" } }]),
      DOCX_REVIEW_VIEW.FINAL,
    );
    expect(final.container.querySelector("tr")).not.toHaveAttribute("data-docx-changed");
  });
});
