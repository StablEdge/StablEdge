/**
 * 用户主题（`.sdt`）的前端状态：当前生效主题、主题库、试用倒计时、换肤运行时产物。
 *
 * 真相在宿主（账号目录下的 active.json）；这里只是镜像，任何窗口收到 `ui_theme_changed`
 * 都重新 load 一次。运行时产物（字体栈前缀、字号偏移、发给插件的变量）由 SkinBridge 写入，
 * ThemeBridge / 插件面板只读。
 */
import { create } from "zustand";
import type { ThemeActiveState, ThemePayload, ThemeSummary } from "../../../generated/commands";
import type { PluginThemeVars } from "../runtime/pluginThemeVars";
import { EMPTY_THEME_LAYOUT_METRICS, type ThemeLayoutMetrics } from "../runtime/themeLayoutVars";
import type { TypeScaleOffset } from "../runtime/typeScaleOffset";

/** 应用后不点「保留」多久自动撤回。 */
export const THEME_TRIAL_MS = 15_000;

export interface ThemeTrial {
  themeId: string;
  /** 主题名（试用条上显示）。 */
  name: string;
  expiresAtMs: number;
  /** 对比度有未通过项：允许用，但试用条标红提示。 */
  lowContrast: boolean;
}

/** 主题接管了哪些通用设置项（设置页对应行显示提示）。 */
export interface ThemeOverrides {
  /** 主题带了区域背景图：窗口背板由主题决定。 */
  backdrop: boolean;
  /** 主题带了字体：界面字体由主题决定。 */
  font: boolean;
}

export interface ThemeRuntime {
  /** 界面字体栈前缀（主题字体族名，含结尾逗号），没有时为空串。 */
  fontPrefix: string;
  typeOffset: TypeScaleOffset | null;
  pluginVars: PluginThemeVars;
  overrides: ThemeOverrides;
  /** 主题指定的侧栏宽度、对话区宽度档位（只在主题生效期间覆盖，不写进偏好）。 */
  layout: ThemeLayoutMetrics;
  /** 每次注入样式加一；ThemeBridge 据此重读主色给 antd。 */
  revision: number;
}

const EMPTY_RUNTIME: ThemeRuntime = {
  fontPrefix: "",
  typeOffset: null,
  pluginVars: {},
  overrides: { backdrop: false, font: false },
  layout: EMPTY_THEME_LAYOUT_METRICS,
  revision: 0,
};

interface UserThemeState {
  /** 当前生效主题的完整数据；官方默认时为 null。 */
  payload: ThemePayload | null;
  /** 最近一次 load 是否完成（未完成时设置页显示加载中）。 */
  loaded: boolean;
  active: ThemeActiveState | null;
  library: ThemeSummary[];
  /** 正在执行的操作（应用 / 删除 / 导出…），按主题 id 标记，避免重复点击。 */
  busy: string | null;
  error: string | null;
  trial: ThemeTrial | null;
  runtime: ThemeRuntime;

  setPayload: (payload: ThemePayload | null) => void;
  setActive: (active: ThemeActiveState | null) => void;
  setLibrary: (library: ThemeSummary[]) => void;
  setBusy: (busy: string | null) => void;
  setError: (error: string | null) => void;
  setTrial: (trial: ThemeTrial | null) => void;
  setRuntime: (patch: Partial<Omit<ThemeRuntime, "revision">>) => void;
  resetRuntime: () => void;
  /** 换账号：整份清空。 */
  clear: () => void;
}

export const useUserThemeStore = create<UserThemeState>((set) => ({
  payload: null,
  loaded: false,
  active: null,
  library: [],
  busy: null,
  error: null,
  trial: null,
  runtime: EMPTY_RUNTIME,

  setPayload: (payload) => set({ payload, loaded: true }),
  setActive: (active) => set({ active }),
  setLibrary: (library) => set({ library }),
  setBusy: (busy) => set({ busy }),
  setError: (error) => set({ error }),
  setTrial: (trial) => set({ trial }),
  setRuntime: (patch) =>
    set((state) => ({
      runtime: { ...state.runtime, ...patch, revision: state.runtime.revision + 1 },
    })),
  resetRuntime: () =>
    set((state) => ({ runtime: { ...EMPTY_RUNTIME, revision: state.runtime.revision + 1 } })),
  clear: () =>
    set((state) => ({
      payload: null,
      loaded: false,
      active: null,
      library: [],
      busy: null,
      error: null,
      trial: null,
      runtime: { ...EMPTY_RUNTIME, revision: state.runtime.revision + 1 },
    })),
}));

/** 当前生效主题 id（官方默认为 null）。 */
export const selectActiveThemeId = (state: UserThemeState): string | null =>
  state.payload?.themeId ?? null;
