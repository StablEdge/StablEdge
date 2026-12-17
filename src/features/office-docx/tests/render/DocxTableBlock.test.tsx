import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { DocxTableBlock } from "../../ui/DocxTableBlock";

const block: Extract<DocxBlock, { kind: "table" }> = {
  kind: "table",
  id: "table-page1",
  align: "center",
  rows: [
    {
      id: "row-1",
      heightTwips: 400,
      cells: [
        {
          id: "cell-1",
          text: "甲\tA",
          gridSpan: 2,
          style: {
            widthTwips: 1440,
            shadingColor: "F0F0F0",
            borderTop: { color: "112233", sizeEighthPt: 8, style: "single" },
            borderRight: { color: "112233", sizeEighthPt: 8, style: "single" },
            borderBottom: { color: "112233", sizeEighthPt: 8, style: "single" },
            borderLeft: { color: "112233", sizeEighthPt: 8, style: "single" },
            borderTl2Br: { color: "445566", sizeEighthPt: 8, style: "single" },
            paddingTopTwips: 20,
            paddingRightTwips: 40,
            paddingBottomTwips: 20,
            paddingLeftTwips: 40,
            align: "center",
            sizeHalfPt: 22,
          },
        },
      ],
    },
  ],
};

describe("DocxTableBlock", () => {
  it("renders stable table metadata, dimensions and borders", () => {
    const view = render(<DocxTableBlock block={block} sourceId="table" defaultFontFamily="等线" />);
    const table = view.container.querySelector("table")!;
    const row = view.container.querySelector("tr")!;
    const cell = view.container.querySelector("td")!;

    expect(table).toHaveStyle({ borderCollapse: "separate", marginLeft: "auto" });
    expect(row).toHaveAttribute("data-docx-unit", "t:table:row-1");
    expect(cell).toHaveAttribute("colspan", "2");
    expect(cell).toHaveStyle({
      width: "96px",
      backgroundColor: "#f0f0f0",
      borderTop: "1pt solid #112233",
      textAlign: "center",
    });
  });

  it("renders diagonal borders and tab placeholders", () => {
    const view = render(<DocxTableBlock block={block} sourceId="table" defaultFontFamily={null} />);

    expect(view.container.querySelector("svg line")).not.toBeNull();
    expect(view.container.querySelector("[data-docx-tab]")).not.toBeNull();
  });
});
