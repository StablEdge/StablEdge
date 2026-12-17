import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DocxAnchor } from "../../../../generated/commands";
import { DocxAnchorArtwork } from "../../ui/DocxAnchorArt";
import { anchorHasArtwork, anchorLineEnds } from "../../ui/docxAnchorArtKind";
import { DocxAnchorFrame } from "../../ui/DocxAnchors";

const EMU_PER_PX = 9525;

function line(extra: Partial<DocxAnchor> = {}): DocxAnchor {
  return {
    id: "hf0-p0-a0",
    kind: "shape",
    wrap: "none",
    behindDoc: false,
    widthEmu: 590 * EMU_PER_PX,
    heightEmu: 0,
    horizontal: { relativeFrom: "column", offsetEmu: 0, align: null },
    vertical: { relativeFrom: "paragraph", offsetEmu: 72 * EMU_PER_PX, align: null },
    insetsEmu: null,
    fillColor: null,
    lineColor: "005192",
    lineWidthEmu: 3 * EMU_PER_PX,
    blocks: [],
    geometry: "line",
    ...extra,
  };
}

describe("anchorLineEnds", () => {
  it("缺省从左上画到右下", () => {
    expect(anchorLineEnds(100, 40, false, false)).toEqual({ x1: 0, y1: 0, x2: 100, y2: 40 });
  });

  it("flipH / flipV 各自对调横 / 纵坐标", () => {
    expect(anchorLineEnds(100, 40, true, false)).toEqual({ x1: 100, y1: 0, x2: 0, y2: 40 });
    expect(anchorLineEnds(100, 40, false, true)).toEqual({ x1: 0, y1: 40, x2: 100, y2: 0 });
  });
});

describe("直线锚点", () => {
  it("算作只画图形的锚点，用 svg 画线，线色线宽取锚点", () => {
    const anchor = line();
    expect(anchorHasArtwork(anchor)).toBe(true);
    const { container } = render(<DocxAnchorArtwork anchor={anchor} />);
    const el = container.querySelector("line");
    expect(el?.getAttribute("x1")).toBe("0");
    expect(el?.getAttribute("x2")).toBe("590");
    expect(el?.getAttribute("y2")).toBe("0");
    expect(el?.getAttribute("stroke")).toBe("#005192");
    expect(el?.getAttribute("stroke-width")).toBe("3");
    // 高为 0 的水平线：svg 至少 1px 并允许溢出，线不被裁掉。
    expect(container.querySelector("svg")?.getAttribute("height")).toBe("1");
  });

  it("没有线条（lineColor none）时不画", () => {
    const { container } = render(<DocxAnchorArtwork anchor={line({ lineColor: "none" })} />);
    expect(container.querySelector("line")).toBeNull();
  });

  it("外框不画边框、底色和内边距", () => {
    const { container } = render(
      <DocxAnchorFrame anchor={line({ fillColor: "FFFFFF" })} left={10} top={20} />,
    );
    const frame = container.querySelector<HTMLElement>("[data-docx-anchor]");
    expect(frame?.style.borderStyle ?? "").toBe("");
    expect(frame?.style.backgroundColor ?? "").toBe("");
    expect(frame?.style.paddingLeft).toBe("0px");
  });
});
