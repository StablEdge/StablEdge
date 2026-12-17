import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLatestRoundFiller } from "./useLatestRoundFiller";

const ROUND_ID = "round-1";
const VIEWPORT_PX = 600;
const SHORT_VIEWPORT_PX = 400;
const PREVIOUS_ROUNDS_PX = 200;
const SHORT_CONTENT_PX = 100;
const LONG_CONTENT_PX = 1000;
const SHRUNK_LONG_CONTENT_PX = 700;

/**
 * jsdom 不排版：上方历史轮次高度固定，最新一轮的 offsetHeight 取自然高度与 min-height 的较大值，
 * 与浏览器里 min-height 生效后的表现一致；滚动范围随内容列底边变化。
 */
function setup() {
  const container = document.createElement("div");
  const content = document.createElement("div");
  const round = document.createElement("div");
  round.dataset.roundId = ROUND_ID;
  content.appendChild(round);
  container.appendChild(content);
  document.body.appendChild(container);

  const state = { naturalPx: SHORT_CONTENT_PX, viewportPx: VIEWPORT_PX };
  const roundHeight = () => Math.max(state.naturalPx, parseFloat(round.style.minHeight) || 0);
  const contentBottom = () => PREVIOUS_ROUNDS_PX + roundHeight();
  const rect = (top: number, height: number) =>
    ({ top, bottom: top + height, height, left: 0, right: 0, width: 0 }) as DOMRect;
  Object.defineProperty(round, "offsetHeight", { get: roundHeight });
  Object.defineProperty(container, "clientHeight", { get: () => state.viewportPx });
  Object.defineProperty(container, "scrollHeight", {
    get: () => Math.max(state.viewportPx, contentBottom()),
  });
  container.getBoundingClientRect = () => rect(0, state.viewportPx);
  round.getBoundingClientRect = () => rect(PREVIOUS_ROUNDS_PX, roundHeight());
  content.getBoundingClientRect = () => rect(0, contentBottom());
  const maxScrollTop = () => container.scrollHeight - container.clientHeight;
  return { container, content, round, state, maxScrollTop };
}

describe("useLatestRoundFiller", () => {
  let onResize: () => void = () => {};

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          onResize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  function mount() {
    const dom = setup();
    const containerRef = { current: dom.container };
    const contentRef = { current: dom.content };
    const hook = renderHook(() => useLatestRoundFiller(containerRef, contentRef, ROUND_ID));
    return { ...dom, ...hook };
  }

  it("内容不足一屏时校准到滚到底恰好让本轮顶边对齐视口顶边", () => {
    const { round, maxScrollTop } = mount();
    expect(round.style.minHeight).toBe(`${VIEWPORT_PX}px`);
    // 不能多滚：最大滚动位置正好等于本轮顶边。
    expect(maxScrollTop()).toBe(PREVIOUS_ROUNDS_PX);
  });

  it("视口变矮后 min-height 往下调，不留可滚动空白", () => {
    const { round, state, maxScrollTop } = mount();
    state.viewportPx = SHORT_VIEWPORT_PX;
    onResize();
    expect(round.style.minHeight).toBe(`${SHORT_VIEWPORT_PX}px`);
    expect(maxScrollTop()).toBe(PREVIOUS_ROUNDS_PX);
  });

  it("内容自然超过一屏后不再收缩也不撑高", () => {
    const { round, state } = mount();
    state.naturalPx = LONG_CONTENT_PX;
    onResize();
    expect(round.style.minHeight).toBe(`${VIEWPORT_PX}px`);
    expect(round.offsetHeight).toBe(LONG_CONTENT_PX);

    state.naturalPx = SHRUNK_LONG_CONTENT_PX;
    onResize();
    expect(round.style.minHeight).toBe(`${VIEWPORT_PX}px`);
    expect(round.offsetHeight).toBe(SHRUNK_LONG_CONTENT_PX);
  });

  it("卸载时移除 min-height", () => {
    const { round, unmount } = mount();
    unmount();
    expect(round.style.minHeight).toBe("");
  });
});
