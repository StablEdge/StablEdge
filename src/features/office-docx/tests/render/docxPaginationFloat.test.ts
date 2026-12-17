import { describe, expect, it } from "vitest";
import type { DocxTableFloat } from "../../../../generated/commands";
import { floatBox, floatShiftPx, floatTargetTop, planFloat } from "../../ui/docxPaginationFloat";

// A4、上下边距 72pt = 96px；正文区高 650px 左右。twips / 15 = px。
const insets = { top: 96, bottom: 96 };
const CONTENT = 930;

function float(ext: Partial<DocxTableFloat> = {}): DocxTableFloat {
  return { vAnchor: "page", hAnchor: "margin", ...ext } as DocxTableFloat;
}

describe("floatTargetTop", () => {
  it("vertAnchor=page 按纸面顶算、margin 按正文区顶算", () => {
    expect(floatTargetTop(float({ yTwips: 6000 }), 100, CONTENT, insets)).toBe(400 - 96);
    expect(floatTargetTop(float({ vAnchor: "margin", yTwips: 6000 }), 100, CONTENT, insets)).toBe(
      400,
    );
  });

  it("vertAnchor=text 或 tblpYSpec=inline 不按页面定位", () => {
    expect(
      floatTargetTop(float({ vAnchor: "text", yTwips: 600 }), 100, CONTENT, insets),
    ).toBeNull();
    expect(floatTargetTop(float({ vAnchor: null }), 100, CONTENT, insets)).toBeNull();
    expect(floatTargetTop(float({ yAlign: "inline" }), 100, CONTENT, insets)).toBeNull();
  });

  it("tblpYSpec 写了时优先于偏移", () => {
    const f = float({ vAnchor: "margin", yAlign: "bottom", yTwips: 6000 });
    expect(floatTargetTop(f, 100, CONTENT, insets)).toBe(CONTENT - 100);
    expect(
      floatTargetTop(float({ vAnchor: "margin", yAlign: "center" }), 100, CONTENT, insets),
    ).toBe((CONTENT - 100) / 2);
  });
});

describe("planFloat", () => {
  const at = (yTwips: number) => float({ vAnchor: "margin", yTwips, topFromTextTwips: 0 });

  it("本页放得下：绕排，正文跳过表格所占的带（x13）", () => {
    expect(planFloat(at(4500), 200, 100, CONTENT, insets, false)).toEqual({
      kind: "wrap",
      top: 300,
      bandTop: 300,
      bandBottom: 500,
    });
  });

  it("绕排带算上与正文的距离", () => {
    const f = float({
      vAnchor: "margin",
      yTwips: 4500,
      topFromTextTwips: 150,
      bottomFromTextTwips: 300,
    });
    expect(planFloat(f, 200, 100, CONTENT, insets, false)).toMatchObject({
      bandTop: 290,
      bandBottom: 520,
    });
  });

  it("已过定位的 y：放得下照行内排（x1），放不下挪到下一页（x3、x12）", () => {
    expect(planFloat(at(1500), 200, 300, CONTENT, insets, false)).toEqual({ kind: "inline" });
    expect(planFloat(at(1500), 800, 300, CONTENT, insets, false)).toEqual({ kind: "nextPage" });
    expect(planFloat(at(1500), 800, 300, CONTENT, insets, true)).toEqual({ kind: "inline" });
  });

  it("从定位的 y 起本页放不下：照行内跨页排，首片往下挪（x2、x11）", () => {
    expect(planFloat(at(4500), 800, 100, CONTENT, insets, false)).toEqual({
      kind: "shift",
      want: 200,
    });
  });

  it("不按页面定位的浮动表格照行内排", () => {
    expect(planFloat(float({ vAnchor: "text" }), 200, 0, CONTENT, insets, false)).toEqual({
      kind: "inline",
    });
  });
});

describe("floatShiftPx", () => {
  it("最多挪到片底碰到纸面底边", () => {
    expect(floatShiftPx(200, 700, CONTENT, insets)).toBe(200);
    expect(floatShiftPx(500, 700, CONTENT, insets)).toBe(CONTENT + 96 - 700);
    expect(floatShiftPx(200, CONTENT + 200, CONTENT, insets)).toBe(0);
  });
});

describe("floatBox", () => {
  const box = { paddingTop: 96, paddingLeft: 120, contentWidth: 554, pageWidth: 794 };

  it("横向按版心 + tblpX 定位，纵向换成页面盒坐标", () => {
    expect(floatBox(float({ xTwips: 300 }), 300, box)).toEqual({
      top: 396,
      left: 140,
      width: 554,
      align: "left",
    });
  });

  it("horzAnchor=page 按整张纸，tblpXSpec 写了时在框里对齐", () => {
    expect(floatBox(float({ hAnchor: "page", xAlign: "center" }), 0, box)).toEqual({
      top: 96,
      left: 0,
      width: 794,
      align: "center",
    });
    expect(floatBox(float({ xAlign: "outside" }), 0, box).align).toBe("right");
  });
});
