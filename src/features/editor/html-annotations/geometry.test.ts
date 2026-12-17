import { describe, expect, it } from "vitest";
import {
  COMMENT_BOX_GAP_PX,
  COMMENT_BOX_HEIGHT_PX,
  COMMENT_BOX_WIDTH_PX,
  SHOT_STATUS_HEIGHT_PX,
  SHOT_STATUS_MARGIN_PX as M,
  SHOT_STATUS_WIDTH_PX,
} from "./constants";
import { commentBoxPosition, shotStatusPosition } from "./geometry";

const BOUNDS = { width: 800, height: 600 };

describe("commentBoxPosition", () => {
  it("下方放得下就放下方", () => {
    const pos = commentBoxPosition({ left: 100, top: 50, width: 100, height: 40 }, BOUNDS);
    expect(pos).toEqual({ left: 100, top: 50 + 40 + COMMENT_BOX_GAP_PX });
  });

  it("下方放不下改放上方", () => {
    const pos = commentBoxPosition({ left: 100, top: 500, width: 100, height: 80 }, BOUNDS);
    expect(pos.top).toBe(500 - COMMENT_BOX_GAP_PX - COMMENT_BOX_HEIGHT_PX);
  });

  it("左右夹在覆盖层内", () => {
    const right = commentBoxPosition({ left: 790, top: 10, width: 5, height: 5 }, BOUNDS);
    expect(right.left).toBe(BOUNDS.width - COMMENT_BOX_WIDTH_PX - COMMENT_BOX_GAP_PX);
    const left = commentBoxPosition({ left: -40, top: 10, width: 5, height: 5 }, BOUNDS);
    expect(left.left).toBe(COMMENT_BOX_GAP_PX);
  });
});

describe("shotStatusPosition（截图中标签四角避让）", () => {
  const RIGHT = BOUNDS.width - M - SHOT_STATUS_WIDTH_PX;
  const BOTTOM = BOUNDS.height - M - SHOT_STATUS_HEIGHT_PX;

  it("没有截图目标时放左上角", () => {
    expect(shotStatusPosition(null, BOUNDS)).toEqual({ left: M, top: M });
  });

  it("目标在左上角：换到右上角", () => {
    const pos = shotStatusPosition({ left: 0, top: 0, width: 200, height: 60 }, BOUNDS);
    expect(pos).toEqual({ left: RIGHT, top: M });
  });

  it("目标占满顶部：换到左下角", () => {
    const pos = shotStatusPosition({ left: 0, top: 0, width: 800, height: 100 }, BOUNDS);
    expect(pos).toEqual({ left: M, top: BOTTOM });
  });

  it("外扩区域也算相交：目标离左上角不到外扩距离时不用左上", () => {
    const near = { left: M + SHOT_STATUS_WIDTH_PX + 4, top: M, width: 50, height: 20 };
    expect(shotStatusPosition(near, BOUNDS)).toEqual({ left: RIGHT, top: M });
  });

  it("四角都相交（目标占满预览）或放不下时不显示", () => {
    expect(shotStatusPosition({ left: 0, top: 0, width: 800, height: 600 }, BOUNDS)).toBeNull();
    expect(shotStatusPosition(null, { width: 40, height: 20 })).toBeNull();
  });
});
