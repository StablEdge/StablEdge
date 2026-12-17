// @vitest-environment jsdom
// Linux 窗口自绘圆角：装上之后跟着最大化 / 全屏 / 岛形态变化的那部分。
// 纯判定见 windowCorners.test.ts，样式规则见 windowCorners.css.test.ts。
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  APP_FORM_ATTR,
  APP_FORM_ISLAND,
  WINDOW_CORNERS_ATTR,
  WINDOW_CORNERS_ROUNDED,
  WINDOW_CORNERS_SETTLE_MS,
} from "./constants";
import { installWindowCorners, type WindowCornersEnv } from "./windowCorners";

interface Harness {
  env: WindowCornersEnv;
  root: HTMLElement;
  setExpanded: (next: boolean | null) => void;
  emitGeometry: () => void;
  flushFrames: () => void;
  unlisten: Mock<() => void>;
}

function createHarness(overrides: Partial<WindowCornersEnv> = {}): Harness {
  const root = document.createElement("html");
  let expanded: boolean | null = false;
  let listener: (() => void) | null = null;
  let frames = new Map<number, () => void>();
  let nextFrame = 1;
  const unlisten = vi.fn<() => void>();
  const env: WindowCornersEnv = {
    root,
    linuxHost: true,
    windowLabel: "main",
    pluginWindowShell: false,
    queryExpanded: vi.fn(() => Promise.resolve(expanded)),
    subscribeGeometry: vi.fn((next: () => void) => {
      listener = next;
      return Promise.resolve(unlisten);
    }),
    requestFrame: (callback) => {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (handle) => {
      frames.delete(handle);
    },
    ...overrides,
  };
  return {
    env,
    root,
    unlisten,
    setExpanded: (next) => {
      expanded = next;
    },
    emitGeometry: () => listener?.(),
    flushFrames: () => {
      const pending = frames;
      frames = new Map();
      for (const callback of pending.values()) callback();
    },
  };
}

const SETTLE_TICKS = 10;

/** 等宿主查询与 MutationObserver 的微任务跑完。 */
async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TICKS; i += 1) await Promise.resolve();
}

const isRounded = (root: HTMLElement) =>
  root.getAttribute(WINDOW_CORNERS_ATTR) === WINDOW_CORNERS_ROUNDED;

describe("installWindowCorners", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("没有环境（非 Linux 宿主）时什么都不做", () => {
    const uninstall = installWindowCorners(null);
    expect(() => uninstall()).not.toThrow();
  });

  it("非 Linux 宿主不挂属性、不订阅、不查询", () => {
    const h = createHarness({ linuxHost: false });
    installWindowCorners(h.env);
    expect(h.root.hasAttribute(WINDOW_CORNERS_ATTR)).toBe(false);
    expect(h.env.subscribeGeometry).not.toHaveBeenCalled();
    expect(h.env.queryExpanded).not.toHaveBeenCalled();
  });

  it("插件窗口壳页永远不挂属性：宿主不能给无边框插件窗口加描边或裁角", async () => {
    const cases: Partial<WindowCornersEnv>[] = [
      { windowLabel: "plugin-window-demo" },
      { pluginWindowShell: true },
      { windowLabel: "colleague-im" },
    ];
    for (const overrides of cases) {
      const h = createHarness(overrides);
      installWindowCorners(h.env);
      h.emitGeometry();
      h.flushFrames();
      await settle();
      expect(h.root.hasAttribute(WINDOW_CORNERS_ATTR)).toBe(false);
      expect(h.env.subscribeGeometry).not.toHaveBeenCalled();
      expect(h.env.queryExpanded).not.toHaveBeenCalled();
    }
  });

  it("主窗口装上即挂圆角，工作区窗口同样生效", async () => {
    const main = createHarness();
    installWindowCorners(main.env);
    expect(isRounded(main.root)).toBe(true);
    await settle();
    expect(isRounded(main.root)).toBe(true);

    const workspace = createHarness({ windowLabel: "workspace-7" });
    installWindowCorners(workspace.env);
    expect(isRounded(workspace.root)).toBe(true);
  });

  it("启动时已是最大化：首次查询后去掉", async () => {
    const h = createHarness();
    h.setExpanded(true);
    installWindowCorners(h.env);
    await settle();
    expect(isRounded(h.root)).toBe(false);
  });

  it("最大化 / 全屏去掉、还原后加回，跟着几何变化按帧回查", async () => {
    const h = createHarness();
    installWindowCorners(h.env);
    await settle();

    h.setExpanded(true);
    h.emitGeometry();
    h.emitGeometry();
    h.flushFrames();
    await settle();
    expect(isRounded(h.root)).toBe(false);
    // 首次查询 + 同一帧内两次几何变化合并成一次。
    expect(h.env.queryExpanded).toHaveBeenCalledTimes(2);

    h.setExpanded(false);
    h.emitGeometry();
    h.flushFrames();
    await settle();
    expect(isRounded(h.root)).toBe(true);
  });

  it("宿主标记晚到：几何停下后再补查一次", async () => {
    const h = createHarness();
    installWindowCorners(h.env);
    await settle();

    h.emitGeometry();
    h.flushFrames();
    await settle();
    expect(isRounded(h.root)).toBe(true);

    h.setExpanded(true);
    vi.advanceTimersByTime(WINDOW_CORNERS_SETTLE_MS);
    await settle();
    expect(isRounded(h.root)).toBe(false);
  });

  it("查询在途时再来的变化合并成查完后补一次", async () => {
    const resolvers: ((value: boolean | null) => void)[] = [];
    const query = () => new Promise<boolean | null>((resolve) => resolvers.push(resolve));
    const queryExpanded = vi.fn(query);
    const h = createHarness({ queryExpanded });
    installWindowCorners(h.env);
    h.emitGeometry();
    h.flushFrames();
    h.emitGeometry();
    h.flushFrames();
    expect(queryExpanded).toHaveBeenCalledTimes(1);

    resolvers[0](false);
    await settle();
    expect(queryExpanded).toHaveBeenCalledTimes(2);
    resolvers[1](true);
    await settle();
    expect(isRounded(h.root)).toBe(false);
  });

  it("查询失败保留上一次的判断", async () => {
    const h = createHarness();
    installWindowCorners(h.env);
    await settle();

    h.setExpanded(null);
    h.emitGeometry();
    h.flushFrames();
    await settle();
    expect(isRounded(h.root)).toBe(true);

    const failing = createHarness({ queryExpanded: () => Promise.reject(new Error("ipc")) });
    installWindowCorners(failing.env);
    await settle();
    expect(isRounded(failing.root)).toBe(true);
  });

  it("进岛去掉、出岛加回", async () => {
    const h = createHarness();
    installWindowCorners(h.env);
    await settle();

    h.root.setAttribute(APP_FORM_ATTR, APP_FORM_ISLAND);
    await settle();
    expect(isRounded(h.root)).toBe(false);

    h.root.removeAttribute(APP_FORM_ATTR);
    await settle();
    expect(isRounded(h.root)).toBe(true);
  });

  it("卸载后撤属性、退订，之后的变化不再生效", async () => {
    const h = createHarness();
    const uninstall = installWindowCorners(h.env);
    await settle();

    uninstall();
    expect(h.root.hasAttribute(WINDOW_CORNERS_ATTR)).toBe(false);
    expect(h.unlisten).toHaveBeenCalledOnce();

    h.root.setAttribute(APP_FORM_ATTR, "workspace");
    h.emitGeometry();
    h.flushFrames();
    vi.advanceTimersByTime(WINDOW_CORNERS_SETTLE_MS);
    await settle();
    expect(h.root.hasAttribute(WINDOW_CORNERS_ATTR)).toBe(false);
  });

  it("订阅还没回来就卸载：回来后立即退订", async () => {
    const subscribers: ((unlisten: () => void) => void)[] = [];
    const unlisten = vi.fn<() => void>();
    const h = createHarness({
      subscribeGeometry: () => new Promise<() => void>((resolve) => subscribers.push(resolve)),
    });
    const uninstall = installWindowCorners(h.env);
    uninstall();
    expect(subscribers).toHaveLength(1);
    subscribers[0](unlisten);
    await settle();
    expect(unlisten).toHaveBeenCalledOnce();
  });
});
