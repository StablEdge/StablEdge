/**
 * 只在 dev 构建里生效的重播入口（用户 11-22 要求）：
 * - 控制台：`window.__seReplayLoading("first")` 重播首次启动完整动画，`("login")` 重播登录后的等待；
 * - 快捷键：Ctrl+Alt+Shift+1 / Ctrl+Alt+Shift+2（按 KeyboardEvent.code，与键盘布局无关）。
 * 播完停留一会儿后自动淡出；Esc 提前关掉。
 * 调用方必须写在 `if (import.meta.env.DEV)` 分支里：正式包里这个分支是死代码，本模块随之被 tree-shaking 去掉。
 */
import { SPLASH_TIMELINE } from "./splashConstants";

export const SPLASH_DEV_REPLAY_GLOBAL = "__seReplayLoading";

export const SPLASH_REPLAY_KIND = {
  FIRST: "first",
  LOGIN: "login",
} as const;
export type SplashReplayKind = (typeof SPLASH_REPLAY_KIND)[keyof typeof SPLASH_REPLAY_KIND];

/** 快捷键：Ctrl+Alt+Shift + 数字键。仓库里没有用到 Ctrl+Alt+Shift 组合的快捷键。 */
export const SPLASH_REPLAY_SHORTCUT_CODES: Readonly<Record<string, SplashReplayKind>> = {
  Digit1: SPLASH_REPLAY_KIND.FIRST,
  Digit2: SPLASH_REPLAY_KIND.LOGIN,
};
export const SPLASH_REPLAY_DISMISS_KEY = "Escape";

/** 重播后停留多久再淡出：完整动画走完再看两遍流光；登录后的等待看两遍流光。 */
const WAVE_VIEW_MS = 3200;
const MS_PER_S = 1000;
export const SPLASH_REPLAY_HOLD_MS: Readonly<Record<SplashReplayKind, number>> = {
  first: SPLASH_TIMELINE.end * MS_PER_S + WAVE_VIEW_MS,
  login: WAVE_VIEW_MS,
};

export type SplashReplayHandlers = {
  replay: (kind: SplashReplayKind) => void;
  dismiss: () => void;
};

type ReplayWindow = Window & { [SPLASH_DEV_REPLAY_GLOBAL]?: (kind: unknown) => void };

function isReplayKind(kind: unknown): kind is SplashReplayKind {
  return kind === SPLASH_REPLAY_KIND.FIRST || kind === SPLASH_REPLAY_KIND.LOGIN;
}

/** 挂上全局函数和快捷键，返回卸载函数。 */
export function installSplashDevReplay(handlers: SplashReplayHandlers): () => void {
  const win = window as ReplayWindow;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  const run = (kind: SplashReplayKind) => {
    clearTimeout(holdTimer);
    handlers.replay(kind);
    holdTimer = setTimeout(handlers.dismiss, SPLASH_REPLAY_HOLD_MS[kind]);
  };
  const fromConsole = (kind: unknown) => {
    if (!isReplayKind(kind)) {
      throw new Error(`${SPLASH_DEV_REPLAY_GLOBAL}: expected "first" | "login"`);
    }
    run(kind);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === SPLASH_REPLAY_DISMISS_KEY) {
      clearTimeout(holdTimer);
      handlers.dismiss();
      return;
    }
    if (!event.ctrlKey || !event.altKey || !event.shiftKey || event.metaKey) return;
    const kind = SPLASH_REPLAY_SHORTCUT_CODES[event.code];
    if (!kind) return;
    event.preventDefault();
    run(kind);
  };
  win[SPLASH_DEV_REPLAY_GLOBAL] = fromConsole;
  window.addEventListener("keydown", onKeyDown);
  return () => {
    clearTimeout(holdTimer);
    window.removeEventListener("keydown", onKeyDown);
    if (win[SPLASH_DEV_REPLAY_GLOBAL] === fromConsole) delete win[SPLASH_DEV_REPLAY_GLOBAL];
  };
}
