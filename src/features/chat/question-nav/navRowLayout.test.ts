import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { NAV_MAX_HEIGHT, NAV_PADDING_BLOCK, NAV_ROW_GAP } from "./navPlacement";
import {
  buildNavRowLayout,
  computeNavWindow,
  navContentHeight,
  navItemBox,
  navSpacers,
  navWindowCovers,
  type NavRowLayout,
} from "./navRowLayout";
import { buildNavRows, findSourceRuns } from "./navRows";
import { NAV_ROW_HEIGHT, NAV_VIRTUAL_OVERSCAN_ROWS } from "./navVirtualConstants";

const Q = NAV_ROW_HEIGHT.QUESTION;
const SW = NAV_ROW_HEIGHT.SWITCH;

/** n 条普通问题，hasSwitch 命中的问题上方多一行分隔行。 */
function layoutOf(
  questions: UserQuestionAnchor[],
  hasSwitch: (idx: number) => boolean = () => false,
  expanded = false,
): NavRowLayout {
  const runs = findSourceRuns(questions, hasSwitch);
  return buildNavRowLayout(
    buildNavRows(questions, hasSwitch, runs, () => expanded),
    questions.length,
  );
}

const plainList = (count: number) =>
  Array.from({ length: count }, (_, idx) => ({ turnId: `q${idx}`, content: `${idx}` }));

/** 全量渲染时的内容高度：上下内边距 + 各行高 + 行间距。 */
function fullHeight(layout: NavRowLayout): number {
  return 2 * NAV_PADDING_BLOCK + layout.offsets[layout.heights.length] - NAV_ROW_GAP;
}

describe("buildNavRowLayout / navItemBox", () => {
  it("前缀和按各行型的固定高度与行间距累加，当前项位置从内边距下沿算起", () => {
    const layout = layoutOf(plainList(4), (idx) => idx === 2);
    expect(layout.heights).toEqual([Q, Q, SW, Q, Q]);
    expect(layout.offsets).toEqual([
      0,
      Q + NAV_ROW_GAP,
      2 * (Q + NAV_ROW_GAP),
      2 * (Q + NAV_ROW_GAP) + SW + NAV_ROW_GAP,
      3 * (Q + NAV_ROW_GAP) + SW + NAV_ROW_GAP,
      4 * (Q + NAV_ROW_GAP) + SW + NAV_ROW_GAP,
    ]);
    // 第 2 条问题在分隔行之下。
    expect(navItemBox(layout, 2)).toEqual({
      top: NAV_PADDING_BLOCK + layout.offsets[3],
      height: Q,
    });
    expect(navItemBox(layout, 9)).toBeNull();
  });

  it("收起的组：组内问题都落在组行上；展开后落在各自的行", () => {
    const questions = [
      { turnId: "a", content: "a" },
      { turnId: "p1", content: "p1", source: "peer" },
      { turnId: "p2", content: "p2", source: "peer" },
    ];
    const collapsed = layoutOf(questions);
    expect(collapsed.rowOfQuestion).toEqual([0, 1, 1]);
    expect(collapsed.heights).toEqual([Q, NAV_ROW_HEIGHT.GROUP]);
    const expanded = layoutOf(questions, undefined, true);
    expect(expanded.rowOfQuestion).toEqual([0, 2, 3]);
    expect(expanded.heights).toEqual([
      Q,
      NAV_ROW_HEIGHT.GROUP,
      NAV_ROW_HEIGHT.SOURCE,
      NAV_ROW_HEIGHT.SOURCE,
    ]);
  });
});

describe("computeNavWindow / navSpacers", () => {
  const layout = layoutOf(plainList(3000), (idx) => idx % 500 === 0 && idx > 0);

  it("窗口行数与总条数无关：可视区按导航高度上限算，再加上下 overscan", () => {
    const visibleRows = Math.ceil(NAV_MAX_HEIGHT / (Q + NAV_ROW_GAP)) + 1;
    for (const scrollTop of [0, 1234, 40000, 1e9]) {
      const range = computeNavWindow(layout, scrollTop, NAV_MAX_HEIGHT, NAV_VIRTUAL_OVERSCAN_ROWS);
      expect(range.end - range.start).toBeLessThanOrEqual(
        visibleRows + 2 * NAV_VIRTUAL_OVERSCAN_ROWS,
      );
      expect(range.start).toBeGreaterThanOrEqual(0);
      expect(range.end).toBeLessThanOrEqual(layout.heights.length);
    }
  });

  it("窗口覆盖整个可视区：首行顶边不晚于 scrollTop，末行底边不早于可视区底边", () => {
    const scrollTop = 30000;
    const range = computeNavWindow(layout, scrollTop, NAV_MAX_HEIGHT, 0);
    const firstTop = NAV_PADDING_BLOCK + layout.offsets[range.start];
    const lastBottom = NAV_PADDING_BLOCK + layout.offsets[range.end] - NAV_ROW_GAP;
    expect(firstTop).toBeLessThanOrEqual(scrollTop);
    expect(lastBottom).toBeGreaterThanOrEqual(scrollTop + NAV_MAX_HEIGHT);
  });

  it("占位块 + 窗口内各行 + flex 行间距 = 全量渲染时的内容高度", () => {
    for (const scrollTop of [0, 5000, 60000]) {
      const range = computeNavWindow(layout, scrollTop, NAV_MAX_HEIGHT, 3);
      const { start, end, before, after } = navSpacers(layout, range);
      const children = [
        ...(before > 0 ? [before] : []),
        ...layout.heights.slice(start, end),
        ...(after > 0 ? [after] : []),
      ];
      // 内边距由伪元素提供：伪元素高 = pad - gap，与子元素之间各隔一道 gap。
      const total =
        2 * (NAV_PADDING_BLOCK - NAV_ROW_GAP) +
        children.reduce((sum, height) => sum + height, 0) +
        (children.length + 1) * NAV_ROW_GAP;
      expect(total).toBe(fullHeight(layout));
    }
  });

  it("navContentHeight 与全量渲染的内容高度一致，空列表只剩内边距", () => {
    expect(navContentHeight(layout)).toBe(fullHeight(layout));
    expect(navContentHeight(layoutOf([]))).toBe(2 * NAV_PADDING_BLOCK);
  });

  it("navWindowCovers：窗口自己的 scrollTop 必然盖住，远处不盖，越界窗口不盖", () => {
    for (const scrollTop of [0, 5000, 60000]) {
      const range = computeNavWindow(layout, scrollTop, NAV_MAX_HEIGHT, 0);
      expect(navWindowCovers(layout, range, scrollTop, NAV_MAX_HEIGHT)).toBe(true);
      expect(navWindowCovers(layout, range, scrollTop + 5000, NAV_MAX_HEIGHT)).toBe(false);
    }
    const start = computeNavWindow(layout, 0, NAV_MAX_HEIGHT, 8);
    expect(navWindowCovers(layout, start, 30000, NAV_MAX_HEIGHT)).toBe(false);
    expect(navWindowCovers(layout, { start: 0, end: 1e6 }, 0, NAV_MAX_HEIGHT)).toBe(false);
  });

  it("非法输入（NaN / Infinity / 负数 / 0 视口）下都能返回，结果夹在有效范围", () => {
    for (const scrollTop of [Number.NaN, Infinity, -Infinity, -500]) {
      for (const viewport of [0, Number.NaN, NAV_MAX_HEIGHT]) {
        const range = computeNavWindow(layout, scrollTop, viewport, 8);
        expect(range.start).toBeGreaterThanOrEqual(0);
        expect(range.end).toBeLessThanOrEqual(layout.heights.length);
        expect(typeof navWindowCovers(layout, range, scrollTop, viewport)).toBe("boolean");
      }
    }
  });

  it("空列表、窗口越界时夹回有效范围", () => {
    const empty = layoutOf([]);
    expect(computeNavWindow(empty, 0, NAV_MAX_HEIGHT, 8)).toEqual({ start: 0, end: 0 });
    expect(navSpacers(empty, { start: 5, end: 9 })).toEqual({
      start: 0,
      end: 0,
      before: 0,
      after: 0,
    });
  });
});

describe("index.css 行高与虚拟列表常量一致", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
  const navBlock = css.slice(css.indexOf(".sd-questionNav {"), css.indexOf(".sd-questionNav::"));

  it("各行型用 height 钉死在常量高度，占位块不做滚动锚点、不被压缩", () => {
    expect(navBlock).toContain(`--question-nav-item-height: ${NAV_ROW_HEIGHT.QUESTION}px;`);
    expect(navBlock).toContain(`--question-nav-source-height: ${NAV_ROW_HEIGHT.SOURCE}px;`);
    expect(navBlock).toContain(`--question-nav-switch-height: ${NAV_ROW_HEIGHT.SWITCH}px;`);
    expect(NAV_ROW_HEIGHT.GROUP).toBe(NAV_ROW_HEIGHT.SOURCE);
    expect(css).toMatch(/\.sd-questionNav-item \{[^}]*height: var\(--question-nav-item-height\);/);
    expect(css).toMatch(
      /\.sd-questionNav-switch \{[^}]*height: var\(--question-nav-switch-height\);/,
    );
    expect(css).toMatch(
      /\.sd-questionNav-item\.is-subagent \{\s*height: var\(--question-nav-source-height\);/,
    );
    expect(css).toMatch(
      /\.sd-questionNav > \.sd-questionNav-spacer \{[^}]*flex-shrink: 0;[^}]*overflow-anchor: none;/,
    );
  });
});
