// @vitest-environment jsdom
/**
 * useNavPlacement 止血回归：当前项变化只做 reveal（不重新量高 / 摆放、不重建 ResizeObserver 与监听），
 * 行变化才重新 place；整行吸附与按实测行高算高度保持不变；悬停进入时 reveal 用最新的当前项。
 */
import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAV_PADDING_BLOCK, NAV_REVEAL_MARGIN, NAV_ROW_GAP } from "./navPlacement";

const h = vi.hoisted(() => ({
  fits: [] as number[][],
  reveals: 0,
  observers: { created: 0, disconnected: 0 },
}));

vi.mock("./navPlacement", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./navPlacement")>();
  return {
    ...actual,
    // place() 每跑一次恰好调一次：拿来数 place 次数与它量到的行高。
    fitNavHeightToRows: (input: Parameters<typeof actual.fitNavHeightToRows>[0]) => {
      h.fits.push([...input.rowHeights]);
      return actual.fitNavHeightToRows(input);
    },
    computeRevealScrollTop: (input: Parameters<typeof actual.computeRevealScrollTop>[0]) => {
      h.reveals += 1;
      return actual.computeRevealScrollTop(input);
    },
  };
});

import { QUESTION_NAV_ITEM_SELECTOR, useNavPlacement } from "./useNavPlacement";

const ROW_HEIGHT = 22;
const SWITCH_HEIGHT = 14;
const NAV_CLIENT_HEIGHT = 100;
const CONTAINER_HEIGHT = 1000;
/** 0..17 普通行、18 模型分隔行、19 普通行：问题序号 0..18。 */
const SWITCH_ROW = 18;
const INITIAL_ROWS = 20;
const ACTIVE_FAR = 15;
/**
 * 从底部往上整行累加到不超过 420（NAV_MAX_HEIGHT）：最后一行 + 分隔行 + 15 个普通行 = 414。
 * 若按固定行高 22 计算会得 398——高度必须来自实测行高。
 */
const FITTED_HEIGHT =
  2 * NAV_PADDING_BLOCK +
  ROW_HEIGHT +
  (SWITCH_HEIGHT + NAV_ROW_GAP) +
  15 * (ROW_HEIGHT + NAV_ROW_GAP);
/** 末尾再加「普通 / 分隔 / 普通」三行后重新整行累加：最后一行 + 2 个分隔行 + 2 个普通行之外只放得下 12 行，得 406。 */
const GROWN_HEIGHT =
  2 * NAV_PADDING_BLOCK +
  ROW_HEIGHT +
  2 * (SWITCH_HEIGHT + NAV_ROW_GAP) +
  2 * (ROW_HEIGHT + NAV_ROW_GAP) +
  12 * (ROW_HEIGHT + NAV_ROW_GAP);
const originalInnerHeight = window.innerHeight;
const OriginalResizeObserver = globalThis.ResizeObserver;

class CountingResizeObserver {
  constructor(_callback: ResizeObserverCallback) {
    h.observers.created += 1;
  }
  observe() {}
  unobserve() {}
  disconnect() {
    h.observers.disconnected += 1;
  }
}

function defineNumber(element: HTMLElement, name: string, value: number, writable = false) {
  Object.defineProperty(element, name, { configurable: true, writable, value });
}

function appendRow(nav: HTMLElement, height: number, isSwitch = false) {
  const previous = nav.lastElementChild as HTMLElement | null;
  const top = previous
    ? previous.offsetTop + previous.offsetHeight + NAV_ROW_GAP
    : NAV_PADDING_BLOCK;
  const row = document.createElement("button");
  row.setAttribute("data-testid", isSwitch ? "question-nav-model-switch" : "question-nav-item");
  defineNumber(row, "offsetHeight", height);
  defineNumber(row, "offsetTop", top);
  nav.append(row);
}

function setup() {
  const container = document.createElement("div");
  const nav = document.createElement("div");
  container.append(nav);
  document.body.append(container);
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
    top: 0,
    bottom: CONTAINER_HEIGHT,
    height: CONTAINER_HEIGHT,
  } as DOMRect);
  defineNumber(nav, "offsetHeight", NAV_CLIENT_HEIGHT);
  defineNumber(nav, "clientHeight", NAV_CLIENT_HEIGHT);
  defineNumber(nav, "scrollTop", 0, true);
  for (let row = 0; row < INITIAL_ROWS; row += 1) {
    appendRow(nav, row === SWITCH_ROW ? SWITCH_HEIGHT : ROW_HEIGHT, row === SWITCH_ROW);
  }
  const navRef = { current: nav as HTMLDivElement };
  // 行集合的标识：与调用方的问题列表一样，内容不变就保持同一引用。
  const rows: unknown = ["initial"];
  const hook = renderHook(
    ({ activeIdx, rows: key }: { activeIdx: number; rows: unknown }) =>
      useNavPlacement(navRef, activeIdx, key),
    { initialProps: { activeIdx: 0, rows } },
  );
  return { container, nav, hook, rows };
}

function lastFit(): number[] {
  return h.fits[h.fits.length - 1];
}

function itemAt(nav: HTMLElement, idx: number): HTMLElement {
  return nav.querySelectorAll<HTMLElement>(QUESTION_NAV_ITEM_SELECTOR)[idx];
}

/** 当前项在导航可视区里（与 computeRevealScrollTop 的判定一致）。 */
function expectRevealed(nav: HTMLElement, idx: number) {
  const item = itemAt(nav, idx);
  expect(item.offsetTop).toBeGreaterThanOrEqual(nav.scrollTop);
  expect(item.offsetTop + item.offsetHeight).toBeLessThanOrEqual(nav.scrollTop + nav.clientHeight);
}

beforeEach(() => {
  h.fits = [];
  h.reveals = 0;
  h.observers = { created: 0, disconnected: 0 };
  Object.defineProperty(window, "innerHeight", { configurable: true, value: CONTAINER_HEIGHT });
  globalThis.ResizeObserver = CountingResizeObserver as unknown as typeof ResizeObserver;
});

afterEach(() => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
  globalThis.ResizeObserver = OriginalResizeObserver;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("useNavPlacement", () => {
  it("整行吸附：高度按实测行高（含较矮的分隔行）只取整行", () => {
    const { nav } = setup();
    expect(h.fits).toHaveLength(1);
    expect(h.fits[0]).toHaveLength(INITIAL_ROWS);
    expect(h.fits[0][SWITCH_ROW]).toBe(SWITCH_HEIGHT);
    expect(nav.style.height).toBe(`${FITTED_HEIGHT}px`);
    expect(nav.getAttribute("data-placement")).not.toBeNull();
  });

  it("当前项变化：不重新 place、不重建 ResizeObserver 与监听，当前行仍被 reveal 到可视区", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    const { nav, hook, rows } = setup();
    const resizeListeners = () =>
      addListener.mock.calls.filter(([type]) => type === "resize").length;
    expect(h.observers.created).toBe(1);
    expect(resizeListeners()).toBe(1);
    const revealsBefore = h.reveals;

    hook.rerender({ activeIdx: ACTIVE_FAR, rows });
    expect(h.reveals).toBe(revealsBefore + 1);
    expect(nav.scrollTop).toBe(
      itemAt(nav, ACTIVE_FAR).offsetTop + ROW_HEIGHT - NAV_CLIENT_HEIGHT + NAV_REVEAL_MARGIN,
    );
    expectRevealed(nav, ACTIVE_FAR);

    hook.rerender({ activeIdx: 2, rows });
    expectRevealed(nav, 2);
    expect(h.fits).toHaveLength(1);
    expect(nav.style.height).toBe(`${FITTED_HEIGHT}px`);
    expect(h.observers).toEqual({ created: 1, disconnected: 0 });
    expect(resizeListeners()).toBe(1);
  });

  it("行变化时重新 place 并按新行量高，当前项照样 reveal", () => {
    const { nav, hook, rows } = setup();
    hook.rerender({ activeIdx: 0, rows });
    expect(h.fits).toHaveLength(1);
    appendRow(nav, ROW_HEIGHT);
    appendRow(nav, SWITCH_HEIGHT, true);
    appendRow(nav, ROW_HEIGHT);
    const nextRows = ["initial", "added"];
    hook.rerender({ activeIdx: ACTIVE_FAR, rows: nextRows });
    expect(h.fits).toHaveLength(2);
    expect(lastFit()).toEqual(Array.from(nav.children, (row) => (row as HTMLElement).offsetHeight));
    expect(lastFit()).toHaveLength(INITIAL_ROWS + 3);
    expect(nav.style.height).toBe(`${GROWN_HEIGHT}px`);
    expectRevealed(nav, ACTIVE_FAR);
    hook.rerender({ activeIdx: 0, rows: nextRows });
    expect(h.fits).toHaveLength(2);
    expect(h.observers).toEqual({ created: 1, disconnected: 0 });
  });

  it("悬停进入对话区：重新 place，并按最新的当前项 reveal（不拿旧闭包）", () => {
    const { container, nav, hook, rows } = setup();
    hook.rerender({ activeIdx: 1, rows });
    hook.rerender({ activeIdx: ACTIVE_FAR, rows });
    const placesBefore = h.fits.length;
    expect(placesBefore).toBe(1);
    nav.scrollTop = 0;
    fireEvent.mouseEnter(container);
    expect(h.fits).toHaveLength(placesBefore + 1);
    expectRevealed(nav, ACTIVE_FAR);
  });

  it("卸载时断开唯一的 ResizeObserver", () => {
    const { hook, rows } = setup();
    hook.rerender({ activeIdx: 3, rows });
    hook.unmount();
    expect(h.observers).toEqual({ created: 1, disconnected: 1 });
  });
});
