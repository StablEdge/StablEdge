/**
 * useQuestionNav.test.tsx 与 useQuestionNav.jump.test.tsx 共用的夹具：
 * ResizeObserver / RAF 替身、轮次与滚动容器 DOM、RenderTurn 构造。
 *
 * 各测试文件顶层调用 `installQuestionNavTestHooks()` 注册每条用例前后的替身装卸。
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";

type RafCallback = FrameRequestCallback;

export class ResizeObserverMock {
  static instances: ResizeObserverMock[] = [];
  readonly observed: Element[] = [];
  readonly callback: ResizeObserverCallback;
  readonly disconnect = vi.fn();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ResizeObserverMock.instances.push(this);
  }

  observe = (target: Element) => {
    this.observed.push(target);
  };

  unobserve = vi.fn();
}

let nextRafId = 1;
// ESM 导出是活绑定：beforeEach 换新 Map 后，测试文件读到的也是新的那个。
export let rafCallbacks = new Map<number, RafCallback>();

export function setNumberProperty(target: object, key: string, value: number) {
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
}

export function flushRaf() {
  const callbacks = [...rafCallbacks.values()];
  rafCallbacks.clear();
  act(() => callbacks.forEach((callback) => callback(0)));
}

function queueRaf(callback: RafCallback) {
  const id = nextRafId++;
  rafCallbacks.set(id, callback);
  return id;
}
const cancelRaf = (id: number) => rafCallbacks.delete(id);

/** 轮次容器 >（模型切换分割线）> 吸顶容器 > 用户气泡，与 ChatMessageList 的 DOM 结构一致。 */
export function makeRound(
  turnId: string,
  { divider = false }: { divider?: boolean } = {},
): { round: HTMLDivElement; bubble: HTMLDivElement; divider: HTMLDivElement | null } {
  const round = document.createElement("div");
  round.dataset.roundId = turnId;
  const dividerEl = divider ? document.createElement("div") : null;
  if (dividerEl) round.appendChild(dividerEl);
  const wrapper = document.createElement("div");
  const bubble = document.createElement("div");
  bubble.dataset.anchorRole = "user";
  bubble.dataset.turnId = turnId;
  wrapper.appendChild(bubble);
  round.appendChild(wrapper);
  return { round, bubble, divider: dividerEl };
}

export function makeScrollBox(content: HTMLElement, { top = 0, scrollTop = 0 } = {}) {
  const scrollBox = document.createElement("div");
  scrollBox.appendChild(content);
  setNumberProperty(scrollBox, "scrollHeight", 800);
  setNumberProperty(scrollBox, "clientHeight", 200);
  setNumberProperty(scrollBox, "scrollTop", scrollTop);
  vi.spyOn(scrollBox, "getBoundingClientRect").mockReturnValue({ top } as DOMRect);
  const scrollTo = vi.fn();
  scrollBox.scrollTo = scrollTo as typeof scrollBox.scrollTo;
  return { scrollBox, scrollTo };
}

export function makeTurn(id: string, role: RenderTurn["role"], text = id): RenderTurn {
  return {
    turnId: id,
    role,
    createdAt: 1,
    endedAt: 1,
    userText: role === "user" ? text : undefined,
    finalText: role === "assistant" ? text : undefined,
    parts: [],
    toolCalls: [],
  };
}

/** 在调用方测试文件的顶层注册替身装卸（hook 注册到调用它的那个文件）。 */
export function installQuestionNavTestHooks() {
  beforeEach(() => {
    ResizeObserverMock.instances = [];
    nextRafId = 1;
    rafCallbacks = new Map();
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    vi.stubGlobal("requestAnimationFrame", vi.fn(queueRaf));
    vi.stubGlobal("cancelAnimationFrame", vi.fn(cancelRaf));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });
}
