/**
 * 壁纸垫底控制器测试共用的夹具：假环境（手动时钟、可手动触发的主题 / 聚焦订阅）、
 * 装上后自动登记卸载的 `install`，和几个断言用的小函数。
 * 只给同目录的 controller*.test.ts 用，运行代码不引。
 */
import { vi, type Mock } from "vitest";
import type { BackdropWallpaper } from "../../platform/backdropWallpaper";
import { BACKDROP_WALLPAPER_ATTR } from "./constants";
import { installBackdropWallpaper, type BackdropWallpaperEnv } from "./controller";
import type { WallpaperThemeInputs } from "./eligibility";

type TimerHandle = ReturnType<typeof setTimeout>;

const KEY_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
export const KEY_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
export const URL_A = "data:image/jpeg;base64,QUFBQQ==";
export const URL_B = "data:image/jpeg;base64,QkJCQg==";

export function ready(dataUrl = URL_A, sourceKey = KEY_A): BackdropWallpaper {
  return { status: "ready", reason: "ok", dataUrl, sourceKey };
}

export function unavailable(reason: string): BackdropWallpaper {
  return { status: "unavailable", reason, dataUrl: null, sourceKey: null };
}

/** 宏任务一轮：等 MutationObserver 回调与取图 Promise 链都落地。 */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 手动时钟 + 定时器：节流只认注入的 `now` / `setTimer`。 */
function manualClock() {
  let clock = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const toHandle = (id: number) => id as unknown as TimerHandle;
  return {
    now: () => clock,
    setTimer: (callback: () => void, ms: number) => {
      seq += 1;
      timers.set(seq, { at: clock + ms, callback });
      return toHandle(seq);
    },
    clearTimer: (handle: TimerHandle) => {
      for (const id of timers.keys()) if (toHandle(id) === handle) timers.delete(id);
    },
    advance(ms: number) {
      clock += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > clock) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    pending: () => timers.size,
  };
}

/** 条件全满足时的主题输入：没开低图形、「窗口背景」是柔和档、系统是浅色。 */
export function baseTheme(): WallpaperThemeInputs {
  return { effectiveLowGraphics: false, effectiveBackdropStyle: "soft", systemPrefersDark: false };
}

export interface Harness {
  env: BackdropWallpaperEnv;
  root: HTMLElement;
  clock: ReturnType<typeof manualClock>;
  fetch: Mock<() => Promise<BackdropWallpaper>>;
  setTheme: (patch: Partial<WallpaperThemeInputs>) => void;
  focus: () => void;
  focusListeners: Set<() => void>;
  themeListeners: Set<() => void>;
}

/** 默认是「Linux 主窗口、原生背板不支持、主题条件满足、宿主给出 ready」；要改哪项用 `overrides` 盖。 */
export function harness(overrides: Partial<BackdropWallpaperEnv> = {}): Harness {
  const root = document.createElement("html");
  root.setAttribute("data-native-backdrop", "none");
  root.setAttribute("data-native-backdrop-reason", "unsupported");
  const clock = manualClock();
  const fetch = vi.fn<() => Promise<BackdropWallpaper>>(() => Promise.resolve(ready()));
  let theme = baseTheme();
  const themeListeners = new Set<() => void>();
  const focusListeners = new Set<() => void>();
  const env: BackdropWallpaperEnv = {
    root,
    linuxHost: true,
    windowLabel: "main",
    pluginWindowShell: false,
    fetchWallpaper: fetch,
    readTheme: () => theme,
    subscribeTheme: (listener) => {
      themeListeners.add(listener);
      return () => themeListeners.delete(listener);
    },
    subscribeFocus: (listener) => {
      focusListeners.add(listener);
      return () => focusListeners.delete(listener);
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...overrides,
  };
  return {
    env,
    root,
    clock,
    fetch,
    setTheme: (patch) => {
      theme = { ...theme, ...patch };
      for (const listener of [...themeListeners]) listener();
    },
    focus: () => {
      for (const listener of [...focusListeners]) listener();
    },
    focusListeners,
    themeListeners,
  };
}

export function wallpaperOn(root: HTMLElement): boolean {
  return root.getAttribute(BACKDROP_WALLPAPER_ATTR) === "on";
}

/** 数 `setAttribute` 的监视记录里写壁纸开关的次数。 */
export function attrWrites(spy: { mock: { calls: unknown[][] } }): number {
  return spy.mock.calls.filter(([name]) => name === BACKDROP_WALLPAPER_ATTR).length;
}

export function setOrRemove(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) root.removeAttribute(name);
  else root.setAttribute(name, value);
}

const disposers: Array<() => void> = [];

/** 记下一个卸载函数，`disposeInstalled()` 时统一调用。 */
export function track(dispose: () => void): () => void {
  disposers.push(dispose);
  return dispose;
}

/** 用夹具的环境装上控制器，并登记卸载。 */
export function install(h: Harness): () => void {
  return track(installBackdropWallpaper(h.env));
}

/** 放进 `afterEach`：把这一条用例里装上的控制器都卸掉，免得监听和定时器漏到下一条。 */
export function disposeInstalled(): void {
  for (const dispose of disposers.splice(0)) dispose();
}
