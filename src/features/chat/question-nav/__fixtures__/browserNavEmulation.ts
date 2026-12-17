/**
 * 测试用：在 jsdom 里模拟 Chromium 对问题导航滚动容器（`.sd-questionNav`）的行为，挂载前装好：
 * - 设 scrollTop 夹在 [0, maxScroll]；`snap` 时再按旧版 CSS 的 `scroll-snap-type: y mandatory`
 *   吸附到「已渲染的行」的最近吸附点（行顶边 − scroll-padding；末尾不是占位块时是 maxScroll），
 *   只用来复现修前的问题；
 * - 隐藏（display:none / 0 尺寸）：读 scrollTop、clientHeight 得 0，内部保留原滚动位置；
 * - 滚动位置变了就派发 scroll 事件：`syncScroll` 时在 setter 里同步派发，否则排队到 `drain`。
 * Edge headless 实测：设到未渲染区读回的是最近已渲染行的吸附点；display:none 后恢复，scrollTop 保留。
 */
import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { NAV_PADDING_BLOCK } from "../navPlacement";
import { NAV_CLIENT_HEIGHT, measureNav } from "./questionNavHarness";

const NAV_CLASS = "sd-questionNav";
const SPACER_TEST_ID = "question-nav-spacer";

export interface NavBrowserEmulation {
  hidden: boolean;
  /** 派发过的 scroll 事件数。 */
  scrollEvents: number;
  /** 程序化写 scrollTop 的次数。 */
  writes: number;
  /** 内部滚动位置（隐藏时也保留）。 */
  position: () => number;
  /** 跑完排队的 scroll 事件；返回跑了几轮（达到上限即视为不收敛）。 */
  drain: (limit?: number) => Promise<number>;
}

function snapTarget(nav: HTMLElement, value: number, snap: boolean): number {
  const { rows, contentHeight } = measureNav(nav);
  const max = Math.max(0, contentHeight - NAV_CLIENT_HEIGHT);
  const clamped = Math.min(Math.max(0, value), max);
  if (!snap || rows.length === 0) return clamped;
  const points = rows.map((row) => Math.max(0, row.top - NAV_PADDING_BLOCK));
  const last = nav.lastElementChild;
  if (last && last.getAttribute("data-testid") !== SPACER_TEST_ID) points.push(max);
  let best = points[0];
  for (const point of points) {
    if (Math.abs(point - clamped) < Math.abs(best - clamped)) best = point;
  }
  return Math.min(best, max);
}

/** 装在原型上（只影响 `.sd-questionNav`），须在 render 之前调用；afterEach 里 vi.restoreAllMocks。 */
export function installNavBrowser({
  snap = false,
  syncScroll = false,
}: { snap?: boolean; syncScroll?: boolean } = {}): NavBrowserEmulation {
  let value = 0;
  let queued: HTMLElement | null = null;
  const state: NavBrowserEmulation = {
    hidden: false,
    scrollEvents: 0,
    writes: 0,
    position: () => value,
    drain: async (limit = 1000) => {
      let rounds = 0;
      while (queued && rounds < limit) {
        const nav = queued;
        queued = null;
        rounds += 1;
        state.scrollEvents += 1;
        fireEvent.scroll(nav);
        await Promise.resolve();
      }
      return rounds;
    },
  };
  const isNav = (el: Element) => el.classList.contains(NAV_CLASS);
  const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    if (!isNav(this)) return top.get!.call(this) as number;
    return state.hidden ? 0 : value;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
    this: Element,
    next: number,
  ) {
    if (!isNav(this)) {
      top.set!.call(this, next);
      return;
    }
    state.writes += 1;
    if (state.hidden) return;
    const target = snapTarget(this as HTMLElement, next, snap);
    if (target === value) return;
    value = target;
    if (syncScroll) {
      state.scrollEvents += 1;
      fireEvent.scroll(this);
    } else {
      queued = this as HTMLElement;
    }
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return isNav(this) && !state.hidden ? NAV_CLIENT_HEIGHT : 0;
  });
  return state;
}

/** 捕获 ResizeObserver 回调，测试里手动触发「容器尺寸变了」。 */
export function captureResizeObservers(): { fire: () => void } {
  const callbacks: ResizeObserverCallback[] = [];
  class CapturingObserver {
    constructor(callback: ResizeObserverCallback) {
      callbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", CapturingObserver);
  return {
    fire: () => {
      for (const callback of callbacks) callback([], {} as ResizeObserver);
    },
  };
}
