/**
 * 谁在要加载画面：启动、刷新、登录后、退出这几条链路上的整页等待分散在不同层（数据升级闸门在
 * 主壳外面，主壳的六处等待在里面，退出阻断层又是另一处）。各处只登记「我在等」，整个窗口只挂
 * 一个 `AppSplashLayer`，有任何一处在等就显示同一个加载画面——层与层交接时不会换实例、不会重播。
 *
 * 登记时可带选项：要不要最短停留（默认要）、读屏句用哪个 key（默认启动文案）。
 * 同时有几处在等：只要有一处要最短停留就停；读屏句取最后登记的那一处。
 * 全部撤销后保留最后一次的选项，宿主据此决定淡出前要不要等够停留时长。
 */
import { useEffect, useSyncExternalStore } from "react";

export const SPLASH_DEMAND = {
  /** 启动期数据升级闸门：等宿主初始化 AppState（Ctrl+R 刷新时也先过这一层）。 */
  STORAGE: "storage",
  /** 主壳的等待分支（连服务器、启动 sidecar、读配置、全局文件夹、UI 偏好）。 */
  SHELL: "shell",
  /** 退出登录清理中。 */
  LOGOUT: "logout",
} as const;
export type SplashDemandSource = (typeof SPLASH_DEMAND)[keyof typeof SPLASH_DEMAND];

/** 读屏句的 i18n key（带命名空间）。画面上不显示文字，只给 role=status。 */
export const SPLASH_STATUS_KEY = {
  STARTUP: "shell:splash.status",
  LOGOUT: "auth:logout.signingOut",
} as const;
export type SplashStatusKey = (typeof SPLASH_STATUS_KEY)[keyof typeof SPLASH_STATUS_KEY];

export type SplashDemandOptions = {
  /** 落版后是否至少停 SPLASH_MIN_HOLD_MS 再淡出；默认 true。 */
  minHold?: boolean;
  statusKey?: SplashStatusKey;
};

export type SplashDemandState = {
  active: boolean;
  minHold: boolean;
  statusKey: SplashStatusKey;
};

type DemandEntry = { minHold: boolean; statusKey: SplashStatusKey; seq: number };

const INITIAL_STATE: SplashDemandState = {
  active: false,
  minHold: true,
  statusKey: SPLASH_STATUS_KEY.STARTUP,
};

const demands = new Map<SplashDemandSource, DemandEntry>();
const listeners = new Set<() => void>();
let state = INITIAL_STATE;
let seq = 0;

function recompute(): void {
  let next: SplashDemandState;
  if (demands.size === 0) {
    next = { ...state, active: false };
  } else {
    const entries = [...demands.values()];
    const latest = entries.reduce((a, b) => (b.seq > a.seq ? b : a));
    next = {
      active: true,
      minHold: entries.some((e) => e.minHold),
      statusKey: latest.statusKey,
    };
  }
  if (
    next.active === state.active &&
    next.minHold === state.minHold &&
    next.statusKey === state.statusKey
  ) {
    return;
  }
  state = next;
  listeners.forEach((listener) => listener());
}

function setDemand(
  source: SplashDemandSource,
  on: boolean,
  minHold: boolean,
  statusKey: SplashStatusKey,
): void {
  const prev = demands.get(source);
  if (on) demands.set(source, { minHold, statusKey, seq: prev?.seq ?? ++seq });
  else demands.delete(source);
  recompute();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): SplashDemandState {
  return state;
}

/** 登记本处是否在等；卸载时自动撤销。 */
export function useSplashDemand(
  source: SplashDemandSource,
  active: boolean,
  options: SplashDemandOptions = {},
): void {
  const minHold = options.minHold ?? true;
  const statusKey = options.statusKey ?? SPLASH_STATUS_KEY.STARTUP;
  useEffect(() => {
    setDemand(source, active, minHold, statusKey);
    return () => setDemand(source, false, minHold, statusKey);
  }, [source, active, minHold, statusKey]);
}

/** 当前登记汇总（引用稳定，内容变了才换新对象）。 */
export function useSplashDemandState(): SplashDemandState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** 当前是否有任何一处在等。 */
export function useSplashDemanded(): boolean {
  return useSplashDemandState().active;
}

export function resetSplashDemandForTest(): void {
  demands.clear();
  seq = 0;
  state = INITIAL_STATE;
  listeners.forEach((listener) => listener());
}
