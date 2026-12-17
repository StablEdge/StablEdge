// @vitest-environment jsdom
/**
 * 问题导航虚拟列表：3000 条（含大段连续来信与若干模型切换行）时 DOM 行数有上限；滚动、
 * 跳到首尾与中间时窗口与当前项正确；预览卡锚点取实际渲染的行；问题列表换新时收起预览卡。
 */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ITEM_TEST_ID,
  NAV_CLIENT_HEIGHT,
  activeRows,
  bigFixture,
  labelOf,
  measureNav,
  mockNavClientHeight,
  renderNav,
  translate,
} from "../../features/chat/question-nav/__fixtures__/questionNavHarness";
import { computeTipTop } from "../../features/chat/question-nav/navPlacement";

const h = vi.hoisted(() => ({ translations: 0 }));

// 导航本身与来源行 / 组行每次渲染都调 useTranslation：拿它数重渲。
vi.mock("react-i18next", () => ({
  useTranslation: () => {
    h.translations += 1;
    return { t: translate };
  },
}));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: (ids: readonly string[]) => new Map(ids.map((id) => [id, "UB 会话"])),
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

/** 用户要求：展开后 DOM 行数不超过约 40。 */
const MAX_DOM_ROWS = 40;
const LAST = 2999;
const VIEWPORT_HEIGHT = 600;
const TIP_HEIGHT = 120;
const originalInnerHeight = window.innerHeight;

function domRows(nav: HTMLElement) {
  return nav.querySelectorAll("button").length;
}

/** 当前项那一行：唯一一个 is-active，且完整落在导航可视区里。 */
function expectActiveVisible(nav: HTMLElement, label: string) {
  const active = activeRows(nav);
  expect(active).toHaveLength(1);
  expect(labelOf(active[0])).toBe(label);
  const row = measureNav(nav).rows.find((entry) => entry.el === active[0])!;
  expect(row.top).toBeGreaterThanOrEqual(nav.scrollTop);
  expect(row.bottom).toBeLessThanOrEqual(nav.scrollTop + NAV_CLIENT_HEIGHT);
}

beforeEach(() => {
  mockNavClientHeight();
});

afterEach(() => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
  vi.restoreAllMocks();
});

describe("ChatQuestionNav 虚拟列表", () => {
  it.each([
    ["大段连续来信（成组）", false],
    ["来信与问题交替（不成组，3000+ 行）", true],
  ])("3000 条 %s：展开后 DOM 行数 ≤ 40，当前项（最后一条）在可视区", (_name, interleaved) => {
    const { nav } = renderNav(bigFixture(interleaved), LAST);
    expect(domRows(nav)).toBeLessThanOrEqual(MAX_DOM_ROWS);
    expect(nav.children.length).toBeLessThanOrEqual(MAX_DOM_ROWS + 2);
    expectActiveVisible(nav, interleaved ? "来信 2999" : "问题 2999");
  });

  it("滚到中间：窗口覆盖可视区、行数仍有上限，内容总高度不变，点击行按真实序号跳转", () => {
    const { nav, scrollToQuestion } = renderNav(bigFixture(), 0);
    const { contentHeight } = measureNav(nav);
    const middle = Math.round(contentHeight / 2);
    nav.scrollTop = middle;
    fireEvent.scroll(nav);
    const { rows, contentHeight: after } = measureNav(nav);
    expect(after).toBe(contentHeight);
    expect(domRows(nav)).toBeLessThanOrEqual(MAX_DOM_ROWS);
    expect(rows[0].top).toBeLessThanOrEqual(middle);
    expect(rows[rows.length - 1].bottom).toBeGreaterThanOrEqual(middle + NAV_CLIENT_HEIGHT);
    expect(labelOf(rows[0].el)).not.toBe("问题 0");
    const plain = rows.find((row) => /^问题 \d+$/.test(labelOf(row.el)))!;
    fireEvent.click(plain.el);
    expect(scrollToQuestion).toHaveBeenCalledWith(Number(labelOf(plain.el).split(" ")[1]));
  });

  it("滚动没跨过行边界时导航与各行都不重渲（窗口不变）", () => {
    const { nav } = renderNav(bigFixture(), 0);
    nav.scrollTop = 5000;
    fireEvent.scroll(nav);
    const first = nav.querySelector("button");
    h.translations = 0;
    nav.scrollTop = 5001;
    fireEvent.scroll(nav);
    expect(h.translations).toBe(0);
    expect(nav.querySelector("button")).toBe(first);
  });

  it("跳到第 1 条、最后一条、中间：当前项唯一且被 reveal 进可视区", () => {
    const questions = bigFixture();
    const { nav, update } = renderNav(questions, 1500);
    expectActiveVisible(nav, "问题 1500");
    update(questions, 0);
    expectActiveVisible(nav, "问题 0");
    expect(nav.scrollTop).toBe(0);
    update(questions, LAST);
    expectActiveVisible(nav, "问题 2999");
    // 从别处滚走后再换当前项，窗口跟着 reveal 回来。
    nav.scrollTop = 100;
    fireEvent.scroll(nav);
    update(questions, 1590);
    expectActiveVisible(nav, "问题 1590");
    expect(domRows(nav)).toBeLessThanOrEqual(MAX_DOM_ROWS);
  });

  it("当前项落在收起的来信组里：组自动展开，组内那一行高亮", () => {
    const questions = bigFixture();
    const { nav, update } = renderNav(questions, 1500);
    update(questions, 1515);
    expectActiveVisible(nav, "来信 1515");
    const group = screen
      .getAllByTestId("question-nav-group")
      .find((row) => row.getAttribute("aria-expanded") === "true");
    expect(labelOf(group!)).toBe("↘ 来信 ×80");
    expect(domRows(nav)).toBeLessThanOrEqual(MAX_DOM_ROWS);
  });

  it("预览卡锚点取实际渲染的那一行：滚到中间后悬停，卡片按该行 rect 定位", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: VIEWPORT_HEIGHT });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("sd-questionNav-tip") ? TIP_HEIGHT : 0;
    });
    const { nav } = renderNav(bigFixture(), 0);
    nav.scrollTop = 20000;
    fireEvent.scroll(nav);
    const items = screen.getAllByTestId(ITEM_TEST_ID);
    const target = items[Math.floor(items.length / 2)];
    const rect = { top: 300, bottom: 322, left: 0, right: 0, height: 22, width: 0, x: 0, y: 300 };
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
    fireEvent.mouseEnter(target);
    const tips = screen.getAllByRole("tooltip");
    expect(tips).toHaveLength(1);
    expect(tips[0]).toHaveTextContent(labelOf(target));
    const expectedTop = computeTipTop(rect, TIP_HEIGHT, { height: VIEWPORT_HEIGHT });
    expect(tips[0].style.top).toBe(`${expectedTop}px`);
  });

  it("问题列表换新时收起预览卡；同一列表重渲不收起", () => {
    const questions = bigFixture();
    const { update } = renderNav(questions, 0);
    fireEvent.mouseEnter(screen.getAllByTestId(ITEM_TEST_ID)[1]);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    update(questions, 1);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    update([...questions], 1);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
