import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NAV_EDGE_GAP,
  NAV_EXPANDED_WIDTH,
  NAV_MAX_HEIGHT,
  NAV_PADDING_BLOCK,
  NAV_REVEAL_MARGIN,
  NAV_ROW_GAP,
  NAV_VIEWPORT_MARGIN,
  TIP_GAP,
  TIP_VIEWPORT_INLINE_MARGIN,
  TIP_VIEWPORT_MARGIN,
  computeNavPopoverPlacement,
  computeOpenScrollTop,
  computeRevealScrollTop,
  computeTipInlineStart,
  computeTipTop,
  fitNavHeightToRows,
  navAvailableBand,
} from "./navPlacement";

const NO_INSETS = { top: 0, bottom: 0 };

describe("computeNavPopoverPlacement", () => {
  it("窗口很矮：高度封顶到扣掉顶部让位与输入框后的可用带，不盖住上方也不钻进输入框", () => {
    const container = { top: 40, bottom: 300 };
    const viewport = { height: 300 };
    const insets = { top: 36, bottom: 120 };
    const placement = computeNavPopoverPlacement({ top: 84, bottom: 172 }, container, viewport, {
      contentHeight: 800,
      insets,
    });
    const bandTop = container.top + insets.top + NAV_EDGE_GAP;
    const bandBottom = container.bottom - insets.bottom - NAV_EDGE_GAP;
    expect(placement.maxHeight).toBe(bandBottom - bandTop);
    expect(container.top + placement.top).toBe(bandTop);
    expect(container.top + placement.top + placement.maxHeight).toBeLessThanOrEqual(bandBottom);
  });

  it("可用带比 0 还小时 maxHeight 不为负", () => {
    const placement = computeNavPopoverPlacement(
      { top: 50, bottom: 60 },
      { top: 0, bottom: 100 },
      { height: 100 },
      { contentHeight: 300, insets: { top: 60, bottom: 60 } },
    );
    expect(placement.maxHeight).toBe(0);
  });

  it("列表很长：按上限封顶，超出部分交给面板内部滚动", () => {
    const placement = computeNavPopoverPlacement(
      { top: 8, bottom: 892 },
      { top: 0, bottom: 900 },
      { height: 900 },
      { contentHeight: 2000, insets: NO_INSETS },
    );
    expect(placement.maxHeight).toBe(NAV_MAX_HEIGHT);
    expect(placement.direction).toBe("center");
    expect(placement.top).toBe((900 - NAV_MAX_HEIGHT) / 2);
  });

  it("短列表在锚点中间居中", () => {
    const placement = computeNavPopoverPlacement(
      { top: 100, bottom: 500 },
      { top: 0, bottom: 900 },
      { height: 900 },
      { contentHeight: 100, insets: NO_INSETS },
    );
    expect(placement).toEqual({ top: 250, maxHeight: NAV_MAX_HEIGHT, direction: "center" });
  });

  it("靠上时往上放不下就往下翻", () => {
    const placement = computeNavPopoverPlacement(
      { top: 20, bottom: 40 },
      { top: 0, bottom: 900 },
      { height: 900 },
      { contentHeight: 200, insets: NO_INSETS },
    );
    expect(placement.direction).toBe("down");
    expect(placement.top).toBe(20);
  });

  it("靠下时往下放不下就往上翻", () => {
    const placement = computeNavPopoverPlacement(
      { top: 860, bottom: 880 },
      { top: 0, bottom: 900 },
      { height: 900 },
      { contentHeight: 200, insets: NO_INSETS },
    );
    expect(placement.direction).toBe("up");
    expect(placement.top).toBe(880 - 200);
  });

  it("容器被窗口裁掉时以窗口为界", () => {
    const container = { top: -200, bottom: 700 };
    const band = navAvailableBand(container, { height: 600 }, NO_INSETS);
    expect(band).toEqual({ top: NAV_VIEWPORT_MARGIN, bottom: 600 - NAV_VIEWPORT_MARGIN });
    const placement = computeNavPopoverPlacement(
      { top: -192, bottom: 692 },
      container,
      { height: 600 },
      { contentHeight: 300, insets: NO_INSETS },
    );
    const viewportTop = container.top + placement.top;
    expect(viewportTop).toBeGreaterThanOrEqual(band.top);
    expect(viewportTop + Math.min(300, placement.maxHeight)).toBeLessThanOrEqual(band.bottom);
  });
});

describe("fitNavHeightToRows（只显示整行）", () => {
  /** 上下内边距 + 上下 1px 边框。 */
  const BORDER = 1;
  const FRAME = NAV_PADDING_BLOCK * 2 + BORDER * 2;
  const NORMAL = 22;
  const SWITCH = 16;
  const SOURCE = 20;
  const sumRows = (rows: number[]) =>
    rows.reduce((total, row) => total + row, 0) + NAV_ROW_GAP * (rows.length - 1);

  it("混合行高：从底部往上放整行，高度正好是这几行之和加内边距，不切半行", () => {
    // 普通行、模型分隔行、带标签的来源行混排，总高远超上限。
    const rows = [
      NORMAL,
      SWITCH,
      NORMAL,
      SOURCE,
      NORMAL,
      NORMAL,
      SWITCH,
      SOURCE,
      NORMAL,
      SOURCE,
      NORMAL,
      SWITCH,
      NORMAL,
      NORMAL,
      SOURCE,
      NORMAL,
      NORMAL,
      SWITCH,
      NORMAL,
      SOURCE,
      NORMAL,
      NORMAL,
    ];
    // 上限落在「底部 6 行」与「底部 7 行」之间，第 7 行只能放下半行。
    const bottomSix = rows.slice(-6);
    const bottomSeven = rows.slice(-7);
    const maxHeight = FRAME + sumRows(bottomSix) + NAV_ROW_GAP + rows.at(-7)! / 2;
    const height = fitNavHeightToRows({
      rowHeights: rows,
      maxHeight,
      frame: FRAME,
      rowGap: NAV_ROW_GAP,
    });
    expect(height).toBe(FRAME + sumRows(bottomSix));
    expect(height).toBeLessThan(FRAME + sumRows(bottomSeven));
    // 不是「固定行高 × 行数」：底部 6 行里有分隔行与来源行。
    expect(height).not.toBe(FRAME + (NORMAL + NAV_ROW_GAP) * bottomSix.length - NAV_ROW_GAP);
  });

  it("上限恰好等于整行高度时把那一行也放进来", () => {
    const rows = [NORMAL, SWITCH, SOURCE, NORMAL];
    const maxHeight = FRAME + sumRows(rows.slice(-3));
    expect(
      fitNavHeightToRows({ rowHeights: rows, maxHeight, frame: FRAME, rowGap: NAV_ROW_GAP }),
    ).toBe(maxHeight);
  });

  it("行数少于上限：高度就是实际内容高度，不留空白", () => {
    const rows = [NORMAL, SWITCH, SOURCE];
    expect(
      fitNavHeightToRows({
        rowHeights: rows,
        maxHeight: NAV_MAX_HEIGHT,
        frame: FRAME,
        rowGap: NAV_ROW_GAP,
      }),
    ).toBe(FRAME + sumRows(rows));
  });

  it("连一行都放不下时退回上限，交给面板内部滚动；没有行时只剩边框", () => {
    const maxHeight = FRAME + NORMAL / 2;
    expect(
      fitNavHeightToRows({ rowHeights: [NORMAL], maxHeight, frame: FRAME, rowGap: NAV_ROW_GAP }),
    ).toBe(maxHeight);
    expect(
      fitNavHeightToRows({ rowHeights: [], maxHeight, frame: FRAME, rowGap: NAV_ROW_GAP }),
    ).toBe(FRAME);
  });
});

describe("computeRevealScrollTop（当前轮自动滚到可见）", () => {
  it("在可视区下方：滚到刚好露出并留白", () => {
    expect(
      computeRevealScrollTop({ itemTop: 500, itemHeight: 22, scrollTop: 0, clientHeight: 200 }),
    ).toBe(500 + 22 - 200 + NAV_REVEAL_MARGIN);
  });

  it("在可视区上方：滚到它上沿并留白，不小于 0", () => {
    expect(
      computeRevealScrollTop({ itemTop: 40, itemHeight: 22, scrollTop: 100, clientHeight: 200 }),
    ).toBe(40 - NAV_REVEAL_MARGIN);
    expect(
      computeRevealScrollTop({ itemTop: 2, itemHeight: 22, scrollTop: 100, clientHeight: 200 }),
    ).toBe(0);
  });

  it("已可见时不动", () => {
    expect(
      computeRevealScrollTop({ itemTop: 120, itemHeight: 22, scrollTop: 100, clientHeight: 200 }),
    ).toBeNull();
  });
});

describe("computeOpenScrollTop（打开导航时对准当前项）", () => {
  const view = { clientHeight: 200, contentHeight: 5000 };
  const maxScroll = 5000 - 200;

  it("不在可视区：居中（取整），上下方向一致", () => {
    const item = { top: 2500, height: 22 };
    const centered = Math.round(2500 + 11 - 100);
    expect(computeOpenScrollTop({ item, scrollTop: 0, ...view })).toBe(centered);
    expect(computeOpenScrollTop({ item, scrollTop: 4000, ...view })).toBe(centered);
  });

  it("已完整可见：不动；只露出半行仍居中", () => {
    const item = { top: 120, height: 22 };
    expect(computeOpenScrollTop({ item, scrollTop: 100, ...view })).toBeNull();
    expect(computeOpenScrollTop({ item, scrollTop: 130, ...view })).toBe(
      Math.round(120 + 11 - 100),
    );
  });

  it("靠前 / 靠后的当前项：居中值夹在 [0, maxScroll]", () => {
    expect(computeOpenScrollTop({ item: { top: 30, height: 22 }, scrollTop: 600, ...view })).toBe(
      0,
    );
    expect(computeOpenScrollTop({ item: { top: 4900, height: 22 }, scrollTop: 0, ...view })).toBe(
      maxScroll,
    );
  });

  it("末项：到底（maxScroll），已在底部时不动；末项可见但没到底也到底", () => {
    const last = { top: 5000 - NAV_PADDING_BLOCK - 22, height: 22 };
    expect(computeOpenScrollTop({ item: last, scrollTop: 0, ...view })).toBe(maxScroll);
    expect(computeOpenScrollTop({ item: last, scrollTop: maxScroll, ...view })).toBeNull();
    expect(computeOpenScrollTop({ item: last, scrollTop: maxScroll - 2, ...view })).toBe(maxScroll);
  });

  it("没有有效当前项：回到底部", () => {
    expect(computeOpenScrollTop({ item: null, scrollTop: 0, ...view })).toBe(maxScroll);
    expect(computeOpenScrollTop({ item: null, scrollTop: maxScroll, ...view })).toBeNull();
  });

  it("内容放得下（短对话）：不滚动", () => {
    const short = { clientHeight: 400, contentHeight: 300 };
    for (const item of [null, { top: 8, height: 22 }, { top: 270, height: 22 }]) {
      expect(computeOpenScrollTop({ item, scrollTop: 0, ...short })).toBeNull();
    }
  });
});

describe("computeTipTop（预览卡视口边界）", () => {
  const viewport = { height: 600 };

  it("以条目为中心", () => {
    expect(computeTipTop({ top: 290, bottom: 310 }, 100, viewport)).toBe(250);
  });

  it("靠近窗口底部时上移，不越过下边", () => {
    const top = computeTipTop({ top: 580, bottom: 600 }, 120, viewport);
    expect(top).toBe(600 - TIP_VIEWPORT_MARGIN - 120);
  });

  it("靠近窗口顶部时下移，不越过上边", () => {
    expect(computeTipTop({ top: 0, bottom: 20 }, 120, viewport)).toBe(TIP_VIEWPORT_MARGIN);
  });

  it("预览很长、比窗口还高时贴顶", () => {
    expect(computeTipTop({ top: 300, bottom: 320 }, 900, viewport)).toBe(TIP_VIEWPORT_MARGIN);
  });
});

describe("computeTipInlineStart（预览卡向行内结束侧弹出）", () => {
  it("放得下时落在导航展开后的外缘再空 TIP_GAP 处", () => {
    expect(computeTipInlineStart(300, 200, 1200)).toBe(300 + NAV_EXPANDED_WIDTH + TIP_GAP);
  });

  it("窗口太窄时往回夹，不越出窗口另一侧", () => {
    const start = computeTipInlineStart(300, 280, 700);
    expect(start).toBe(700 - TIP_VIEWPORT_INLINE_MARGIN - 280);
    expect(start).toBeLessThan(300 + NAV_EXPANDED_WIDTH + TIP_GAP);
  });

  it("卡片比窗口还宽时贴起始边", () => {
    expect(computeTipInlineStart(300, 900, 600)).toBe(TIP_VIEWPORT_INLINE_MARGIN);
  });
});

describe("index.css 问题导航的方向与宽度", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
  const navBlock = css.slice(css.indexOf(".sd-questionNav {"), css.indexOf(".sd-questionNav::"));

  it("展开宽度与 NAV_EXPANDED_WIDTH 一致", () => {
    expect(navBlock).toContain(`--question-nav-expanded-width: ${NAV_EXPANDED_WIDTH}px;`);
  });

  it("上下内边距与行间距和整行高度计算用的常量一致；关闭滚动锚定，不做 scroll-snap", () => {
    expect(navBlock).toContain(`--question-nav-pad-block: ${NAV_PADDING_BLOCK}px;`);
    expect(navBlock).toContain(`--question-nav-row-gap: ${NAV_ROW_GAP}px;`);
    expect(navBlock).toMatch(/gap: var\(--question-nav-row-gap\);/);
    // 上下留白由吸顶 / 吸底伪元素提供：高 = 内边距 − 行间距，加上一道行间距正好是内边距。
    expect(css).toMatch(
      /height: calc\(var\(--question-nav-pad-block\) - var\(--question-nav-row-gap\)\);/,
    );
    // 吸附只认已渲染的行，会把跳到窗口外的 scrollTop 拉回窗口边（Edge 实测：设 30000 读回 576）；
    // 定位由 JS 按前缀和算。占位块随窗口变高变矮，锚定会把滚动位置带走。
    expect(navBlock).toMatch(/overflow-anchor: none;/);
    expect(navBlock).not.toMatch(/scroll-snap-type\s*:/);
    expect(css).not.toMatch(/\.sd-questionNav[^{]*\{[^}]*scroll-snap-align\s*:/);
  });

  it("贴行内起始边（逻辑属性），不再写死 right", () => {
    expect(navBlock).toMatch(/inset-inline-start:/);
    expect(navBlock).not.toMatch(/^\s*right:/m);
  });
});
