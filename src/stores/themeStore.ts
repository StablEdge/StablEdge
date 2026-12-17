import { create } from "zustand";
import { persist } from "zustand/middleware";
import { PERSIST_KEY } from "../platform/storage";
import {
  LOW_GRAPHICS_DEFAULT,
  LOW_GRAPHICS_LOCK,
  type LowGraphicsLock,
} from "../shared/theme/constants";
import { applyLowGraphics } from "../shared/theme/lowGraphics";
import * as motion from "../shared/theme/motionPreference";
import {
  DEFAULT_BACKDROP_STYLE,
  effectiveBackdropStyle,
  resolveBackdropStyle,
  type BackdropStyle,
} from "../shared/theme/backdropStyle";
import {
  CHAT_FONT_FAMILY_DEFAULT,
  DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
  DEFAULT_CHAT_COLUMN_WIDTH,
  LEGACY_CHAT_WIDE_SCALE_KEY,
  resolveChatColumnCustomWidth,
  resolveChatColumnWidth,
  resolveChatFontFamily,
  type ChatColumnWidthMode,
  type ChatFontFamilyMode,
} from "../shared/theme/chatLayout";
import {
  DEFAULT_FONT_SIZE,
  FONT_DEFAULT_REVISION,
  getDefaultFontFamily,
  normalizePersistedFont,
  resolveFontSize,
  type FontFamilyKey,
  type FontSizeKey,
} from "./themeFonts";
import {
  getInitialSystemPrefersDark,
  initNativeSystemTheme,
  subscribeSystemTheme,
} from "./themeSystemSource";

// 字号档位与字体预设已按职责移到 `./themeFonts`；这里原样 re-export，消费方 import 路径不变。
export {
  DEFAULT_FONT_SIZE,
  FONT_FAMILY_HARMONY,
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_OPTIONS,
  getDefaultFontFamily,
  getFontFamilyValue,
  getFontSizePx,
  isFontFamilyKey,
  isFontSizeKey,
  normalizePersistedFont,
  resolveFontSize,
  type FontFamilyKey,
  type FontSizeKey,
} from "./themeFonts";

export type ThemeMode = "light" | "dark" | "system";

interface ThemeState {
  mode: ThemeMode;
  fontSize: FontSizeKey;
  fontFamily: FontFamilyKey;
  /** 默认字体迁移版本（见 `normalizePersistedFont`）：已迁移过的不再迁。 */
  fontDefaultRevision: number;
  /**
   * 低图形模式（用户偏好）：去掉模糊、滤镜、大阴影与装饰性循环动画，给弱 GPU / 软件渲染的机器
   * 减负。实际生效值还要叠加 `lowGraphicsLock`，消费方一律读 `selectEffectiveLowGraphics`。
   */
  lowGraphics: boolean;
  /** 宿主图形性能判定给出的锁定状态。运行时状态，不持久化、不改写用户偏好。 */
  lowGraphicsLock: LowGraphicsLock;
  /** 「窗口背景」档位（见 `shared/theme/backdropStyle`）；低图形模式下生效值强制为纯色。 */
  backdropStyle: BackdropStyle;
  /** 动效：跟随系统 / 始终开启（`shared/theme/motionPreference`）。 */
  motionPreference: motion.MotionPreference;
  /** 「系统关了动画」提示条点过关闭或「始终开启」：一次性提示，以后不再弹。 */
  motionOffNoticeDismissed: boolean;
  /** 对话区排版（设置 › 通用 与顶部栏布局下拉的「对话布局」分区同源，见 `shared/theme/chatLayout`）。 */
  chatColumnWidth: ChatColumnWidthMode;
  chatColumnCustomWidthPx: number;
  chatFontFamily: ChatFontFamilyMode;
  /**
   * 宿主固定关闭系统背板（Win10 专版返回 `disabled`）。运行时状态，不持久化：
   * 为真时设置页隐藏「窗口背景」，按纯色处理。
   */
  nativeBackdropDisabled: boolean;
  /**
   * 反映 OS `prefers-color-scheme` 当前是否为 dark。仅在 mode === "system"
   * 时参与 isDark 派生，本身**不持久化**：每次启动重新探测，并通过模块级
   * 监听器随 OS 翻转。
   */
  systemPrefersDark: boolean;
  setMode: (mode: ThemeMode) => void;
  setFontSize: (size: FontSizeKey) => void;
  setFontFamily: (family: FontFamilyKey) => void;
  /** 锁定（`locked`）期间无操作。 */
  setLowGraphics: (enabled: boolean) => void;
  setBackdropStyle: (style: BackdropStyle) => void;
  setMotionPreference: (pref: motion.MotionPreference) => void;
  dismissMotionOffNotice: () => void;
  setChatColumnWidth: (mode: ChatColumnWidthMode) => void;
  setChatFontFamily: (mode: ChatFontFamilyMode) => void;
  /** 仅供 `ThemeBridge` 按宿主返回的诊断码写回。 */
  _setNativeBackdropDisabled: (disabled: boolean) => void;
  /** 仅供 `features/graphics-capability` 按宿主判定写回。 */
  _setLowGraphicsLock: (lock: LowGraphicsLock) => void;
  /** 仅供本模块把 `themeSystemSource` 两路来源的结果写回；业务代码不应直接调用。 */
  _setSystemPrefersDark: (next: boolean) => void;
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      mode: "system",
      fontSize: DEFAULT_FONT_SIZE,
      fontFamily: getDefaultFontFamily(),
      fontDefaultRevision: FONT_DEFAULT_REVISION,
      lowGraphics: LOW_GRAPHICS_DEFAULT,
      lowGraphicsLock: LOW_GRAPHICS_LOCK.NONE,
      backdropStyle: DEFAULT_BACKDROP_STYLE,
      motionPreference: motion.MOTION_PREF_DEFAULT,
      motionOffNoticeDismissed: false,
      chatColumnWidth: DEFAULT_CHAT_COLUMN_WIDTH,
      chatColumnCustomWidthPx: DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
      chatFontFamily: CHAT_FONT_FAMILY_DEFAULT,
      nativeBackdropDisabled: false,
      systemPrefersDark: getInitialSystemPrefersDark(),
      setMode: (mode) => set({ mode }),
      setFontSize: (fontSize) => set({ fontSize }),
      setFontFamily: (fontFamily) => set({ fontFamily }),
      setLowGraphics: (lowGraphics) => {
        if (get().lowGraphicsLock !== LOW_GRAPHICS_LOCK.LOCKED) set({ lowGraphics });
      },
      setBackdropStyle: (backdropStyle) => set({ backdropStyle }),
      setMotionPreference: (motionPreference) => set({ motionPreference }),
      dismissMotionOffNotice: () => set({ motionOffNoticeDismissed: true }),
      setChatColumnWidth: (chatColumnWidth) => set({ chatColumnWidth }),
      setChatFontFamily: (chatFontFamily) => set({ chatFontFamily }),
      _setNativeBackdropDisabled: (nativeBackdropDisabled) => set({ nativeBackdropDisabled }),
      _setLowGraphicsLock: (lowGraphicsLock) => set({ lowGraphicsLock }),
      _setSystemPrefersDark: (next) => set({ systemPrefersDark: next }),
    }),
    {
      name: PERSIST_KEY.THEME_STORAGE,
      // `systemPrefersDark` / `nativeBackdropDisabled` / `lowGraphicsLock` 是运行时派生态，不参与持久化。
      partialize: (s) => ({
        mode: s.mode,
        fontSize: s.fontSize,
        fontFamily: s.fontFamily,
        fontDefaultRevision: s.fontDefaultRevision,
        lowGraphics: s.lowGraphics,
        backdropStyle: s.backdropStyle,
        motionPreference: s.motionPreference,
        motionOffNoticeDismissed: s.motionOffNoticeDismissed,
        chatColumnWidth: s.chatColumnWidth,
        chatColumnCustomWidthPx: s.chatColumnCustomWidthPx,
        chatFontFamily: s.chatFontFamily,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ThemeState>;
        // 旧版「宽屏放大」字段按原始对象读出，与宽度旧值（最宽→宽）一起交给 resolveChatColumnWidth；
        // 早期的对话字号、输入框行数（chatFontSize / composerMinLines）已撤掉，读到不合并，写回即丢弃。
        const legacyWideScale = (persisted as Record<string, unknown> | null | undefined)?.[
          LEGACY_CHAT_WIDE_SCALE_KEY
        ];
        return {
          ...current,
          mode: saved.mode ?? current.mode,
          fontSize: resolveFontSize(saved.fontSize),
          lowGraphics:
            typeof saved.lowGraphics === "boolean" ? saved.lowGraphics : current.lowGraphics,
          backdropStyle: resolveBackdropStyle(saved.backdropStyle),
          chatColumnWidth: resolveChatColumnWidth(saved.chatColumnWidth, legacyWideScale),
          chatColumnCustomWidthPx: resolveChatColumnCustomWidth(saved.chatColumnCustomWidthPx),
          chatFontFamily: resolveChatFontFamily(saved.chatFontFamily),
          ...motion.resolvePersistedMotion(saved),
          ...normalizePersistedFont(saved),
        };
      },
    },
  ),
);

// 模块加载时订阅 OS 主题变化，应用全程不解绑；HMR 重载本模块时由下方 dispose 取消，免得重复订阅。
const _unsubscribeSystemTheme = subscribeSystemTheme((next) =>
  useThemeStore.getState()._setSystemPrefersDark(next),
);
const _disposeNativeSystemTheme = initNativeSystemTheme((next) =>
  useThemeStore.getState()._setSystemPrefersDark(next),
);

// persist 走 localStorage，建 store 时已同步水合；在模块加载这一刻就挂根节点属性，
// 比 React 首次渲染（要等 i18n 初始化）更早，不会先闪一帧带模糊的界面。
applyLowGraphics(selectEffectiveLowGraphics(useThemeStore.getState()));
motion.applyMotionPreference(useThemeStore.getState().motionPreference);
const _unsubscribeLowGraphics = useThemeStore.subscribe((state, prev) => {
  const next = selectEffectiveLowGraphics(state);
  if (next !== selectEffectiveLowGraphics(prev)) applyLowGraphics(next);
  if (state.motionPreference !== prev.motionPreference) {
    motion.applyMotionPreference(state.motionPreference);
  }
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    _unsubscribeSystemTheme();
    _disposeNativeSystemTheme();
    _unsubscribeLowGraphics();
  });
}

/**
 * 全仓共享的"当前是否暗色"派生：消费方一律 `useThemeStore(selectIsDark)`，
 * 不再自行 `matchMedia` —— 那种写法在 system 模式下 OS 切换不会触发 React
 * 重渲染，会让 antd token / 业务派生态与根 class 长期错位。
 */
export const selectIsDark = (s: ThemeState): boolean =>
  s.mode === "dark" || (s.mode === "system" && s.systemPrefersDark);

/**
 * 实际生效的低图形模式：用户偏好，或宿主判定待定 / 判为低性能。待定也算，是为了弱机上
 * 不先闪一帧带模糊的界面。用函数声明：上方模块加载时就要调用。
 */
export function selectEffectiveLowGraphics(s: ThemeState): boolean {
  return s.lowGraphics || s.lowGraphicsLock !== LOW_GRAPHICS_LOCK.NONE;
}

/** 判为低性能、低图形模式被固定开启（设置里开关不可操作）。 */
export const selectLowGraphicsLocked = (s: ThemeState): boolean =>
  s.lowGraphicsLock === LOW_GRAPHICS_LOCK.LOCKED;

/** 实际生效的「窗口背景」：低图形模式（生效值）或宿主关闭背板（Win10 专版）时强制纯色。 */
export const selectEffectiveBackdropStyle = (s: ThemeState): BackdropStyle =>
  effectiveBackdropStyle(
    s.backdropStyle,
    selectEffectiveLowGraphics(s) || s.nativeBackdropDisabled,
  );
