import { describe, expect, it } from "vitest";

import {
  expandToNatural,
  fitSlack,
  lineBoxesFromRects,
  lineCutBetween,
  naturalLineBoxes,
  paragraphFitBottom,
  runLineBoxes,
  type LineBox,
} from "../../ui/docxLineBoxes";

const PX = 96 / 72;

/** 固定行距 lineHeightPt、字形内容区 glyphPt 高、居中于行盒的 n 行（从 0 起）。 */
function exactLines(n: number, lineHeightPt: number, glyphPt: number) {
  const lh = lineHeightPt * PX;
  const glyph = glyphPt * PX;
  return Array.from({ length: n }, (_, k) => {
    const mid = k * lh + lh / 2;
    return { top: mid - glyph / 2, bottom: mid + glyph / 2 };
  });
}

describe("lineBoxesFromRects", () => {
  it("引擎关闭：照旧只用字形矩形", () => {
    const rects = exactLines(2, 28, 12);
    expect(lineBoxesFromRects(rects, null)).toEqual(rects);
  });

  it("固定行距：行盒 = 字形中线上下各半个行高（y17 固定 28pt 续页放 24 行）", () => {
    const lh = 28 * PX;
    const rects = exactLines(25, 28, 12);
    const boxes = lineBoxesFromRects(rects, {
      lineHeight: lh,
      contentTop: 0,
      contentBottom: 25 * lh,
    });
    expect(boxes).toHaveLength(25);
    expect(boxes[24]!.bottom).toBeCloseTo(25 * lh, 6);
    expect(boxes[1]!.top).toBeCloseTo(boxes[0]!.bottom, 6);
    // 正文高 697.9pt：第 25 行字形底只到 692pt（会多放一行），行盒底 700pt 放不下。
    const limit = 697.9 * PX;
    expect(rects.filter((r) => r.bottom <= limit)).toHaveLength(25);
    expect(boxes.filter((b) => b.bottom <= limit)).toHaveLength(24);
  });

  it("固定 27.9pt：25 行 697.5pt 放得下", () => {
    const lh = 27.9 * PX;
    const boxes = lineBoxesFromRects(exactLines(26, 27.9, 12), {
      lineHeight: lh,
      contentTop: 0,
      contentBottom: 26 * lh,
    });
    expect(boxes.filter((b) => b.bottom <= 697.9 * PX + 0.5)).toHaveLength(25);
  });

  it("行盒限在段落内容区里；比行高高的字形（行内图片）保留自身高度", () => {
    const lh = 20;
    const boxes = lineBoxesFromRects(
      [
        { top: 4, bottom: 16 },
        { top: 20, bottom: 60 },
      ],
      { lineHeight: lh, contentTop: 2, contentBottom: 60 },
    );
    expect(boxes).toEqual([
      { top: 2, bottom: 20 },
      { top: 20, bottom: 60 },
    ]);
  });

  it("取不到行高（normal）：退回字形矩形", () => {
    const rects = [{ top: 4, bottom: 16 }];
    expect(
      lineBoxesFromRects(rects, { lineHeight: Number.NaN, contentTop: 0, contentBottom: 20 }),
    ).toEqual(rects);
  });
});

describe("lineBoxesFromRects with a raised baseline", () => {
  it("restores the line box centre from the shifted glyph rect", () => {
    // 行高 40、字形高 16：文字下移 4（raise = −4）后字形在 16–32，行盒仍是 0–40。
    // 内容区高 90 不是行高的整数倍（段里还有别的东西）：走逐行扩展。
    const frame = { lineHeight: 40, contentTop: 0, contentBottom: 90, raise: -4 };
    expect(
      lineBoxesFromRects(
        [
          { top: 16, bottom: 32 },
          { top: 56, bottom: 72 },
        ],
        frame,
      ),
    ).toEqual([
      { top: 0, bottom: 40 },
      { top: 40, bottom: 80 },
    ]);
  });

  it("divides an exact-spacing paragraph evenly even when glyph rects overlap", () => {
    // 固定 20pt 里的 16pt 微软雅黑：内容区 21.1pt 比行高还高，相邻行的字形矩形重叠 1.5px。
    const lh = (20 * 96) / 72;
    const glyph = (21.1 * 96) / 72;
    const rects = Array.from({ length: 7 }, (_, k) => ({
      top: k * lh + lh / 2 - glyph / 2,
      bottom: k * lh + lh / 2 + glyph / 2,
    }));
    const boxes = lineBoxesFromRects(rects, {
      lineHeight: lh,
      contentTop: 0,
      contentBottom: 7 * lh,
    });
    expect(boxes).toHaveLength(7);
    expect(boxes[2]!.bottom).toBeCloseTo(3 * lh, 6);
    expect(boxes[3]!.top).toBeCloseTo(3 * lh, 6);
  });

  it("judges page fit by the natural line box, not the glyph rect or the full line box", () => {
    // 16pt、1.5 倍（行高 41.6px）、自然行高 27.7px、字形高 21.3px；文字贴行顶（多出的全在下方）。
    const natural = 27.7;
    const line: LineBox = { top: 3.2, bottom: 24.5 };
    expandToNatural(line, natural);
    expect(line.top).toBeCloseTo(0, 6);
    expect(line.bottom).toBeCloseTo(27.7, 6);
    // 整段（单行）放不放得下看自然行盒的底 27.7，不是段落盒底 41.6。
    expect(paragraphFitBottom([line], 41.6)).toBeCloseTo(27.7, 6);
    // 段末的下边框接在自然行盒下面一起算，不超过段落盒底（y43_pbdr_grid）。
    expect(paragraphFitBottom([line], 47.6, 6)).toBeCloseTo(33.7, 6);
    expect(paragraphFitBottom([line], 30, 6)).toBe(30);
    // 字形矩形口径（没有自然行高）照旧看段落盒底；行内图片比自然行高高时保留自身高度。
    expect(paragraphFitBottom([{ top: 3.2, bottom: 24.5 }], 41.6)).toBe(41.6);
    const tall: LineBox = { top: 0, bottom: 60 };
    expandToNatural(tall, natural);
    expect(tall).toEqual({ top: 0, bottom: 60, natural: true });
  });

  it("places natural line boxes from the layout, not from pixel-snapped glyph rects", () => {
    // 1.5 倍无网格：行高 36、自然行高 24、文字上移 6（多出的行距全在下方）→ 自然行盒贴行顶。
    const frame = { lineHeight: 36, contentTop: 10, contentBottom: 118, raise: 6 };
    const boxes = naturalLineBoxes(frame, 24, 3)!;
    expect(boxes.map((b) => [b.top, b.bottom])).toEqual([
      [10, 34],
      [46, 70],
      [82, 106],
    ]);
    expect(boxes.every((b) => b.natural && b.raise === 6)).toBe(true);
    // 跨页切点仍是行盒分界；容差只留浮点误差。
    expect(lineCutBetween(boxes[0]!, boxes[1]!)).toBe(46);
    expect(fitSlack(boxes, 0.5)).toBe(0.01);
    expect(fitSlack([{ top: 0, bottom: 10 }], 0.5)).toBe(0.5);
    // 最小值生效（文字下移 6）：自然行盒贴行底；单倍网格（不移）：居中。
    expect(naturalLineBoxes({ ...frame, raise: -6 }, 24, 3)![0]).toEqual({
      top: 22,
      bottom: 46,
      natural: true,
      raise: -6,
    });
    expect(naturalLineBoxes({ ...frame, raise: 0 }, 24, 3)![0]).toEqual({
      top: 16,
      bottom: 40,
      natural: true,
    });
    // 行数对不上、内容区不是行高的整数倍、自然行高比行高高：退回字形矩形。
    expect(naturalLineBoxes(frame, 24, 2)).toBeNull();
    expect(naturalLineBoxes({ ...frame, contentBottom: 130 }, 24, 3)).toBeNull();
    expect(naturalLineBoxes(frame, 40, 3)).toBeNull();
  });

  it("unions the natural boxes of the runs on a mixed-size line", () => {
    // 两行：第 1 行只有小字（自然 20），第 2 行小字 + 大字（自然 40，中线比小字高 4）。单倍：行高 = 自然行高。
    const lines: LineBox[] = [
      { top: 2, bottom: 18 },
      { top: 30, bottom: 62 },
    ];
    runLineBoxes(lines, [
      { mid: 10, lineHeight: 20, natural: 20, raise: 0 },
      { mid: 50, lineHeight: 20, natural: 20, raise: 0 },
      { mid: 46, lineHeight: 40, natural: 40, raise: 0 },
    ]);
    expect(lines[0]).toEqual({ top: 0, bottom: 20, natural: true, boxTop: 0 });
    expect(lines[1]).toEqual({ top: 26, bottom: 66, natural: true, boxTop: 26 });
    expect(lineCutBetween(lines[0]!, lines[1]!)).toBe(26);
    expect(paragraphFitBottom(lines, 70)).toBe(66);
    expect(fitSlack(lines, 0.5)).toBe(0.01);
    // 1.5 倍（行高 30、行盒下移 5）：自然行盒贴行盒顶，多出的行距在下方，不计入放不放得下。
    const spaced15: LineBox[] = [{ top: 7, bottom: 23 }];
    runLineBoxes(spaced15, [{ mid: 15, lineHeight: 30, natural: 20, raise: 5 }]);
    expect(spaced15[0]).toEqual({ top: 0, bottom: 20, natural: true, boxTop: 0 });
    // 没有 run 落在上面的行（如只有图片）不动。
    const alone: LineBox[] = [{ top: 100, bottom: 160 }];
    runLineBoxes(alone, [{ mid: 10, lineHeight: 20, natural: 20, raise: 0 }]);
    expect(alone[0]).toEqual({ top: 100, bottom: 160 });
  });

  it("moves the page cut between two glyph rects by the raise", () => {
    // 行高 30、字形高 16、文字上移 5：字形在 2–18 与 32–48，行盒分界在 30。
    expect(lineCutBetween({ top: 2, bottom: 18 }, { top: 32, bottom: 48, raise: 5 })).toBe(30);
    expect(lineCutBetween({ top: 7, bottom: 23 }, { top: 37, bottom: 53 })).toBe(30);
  });
});
