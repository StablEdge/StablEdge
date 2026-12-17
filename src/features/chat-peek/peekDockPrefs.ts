/**
 * 临时编辑器的用户设置：从对话哪一侧滑入、占对话区多宽。
 *
 * 两个入口写同一份值：布局编辑页底栏（侧别 + 宽度滑块），以及临时编辑器与对话之间的
 * 分隔条。宽度存的是相对**对话区**的比例，而不是像素，窗口缩放后观感不变。
 */
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import type { PrefValues } from "../../stores/workspaceLayoutPrefs";

export const PREF_KEY_CHAT_PEEK_SIDE = "chatPeek.side";
export const PREF_KEY_CHAT_PEEK_RATIO = "chatPeek.widthRatio";

export const PEEK_DOCK_SIDE = {
  LEFT: "left",
  RIGHT: "right",
} as const;

export type PeekDockSide = (typeof PEEK_DOCK_SIDE)[keyof typeof PEEK_DOCK_SIDE];

export const PEEK_DOCK_RATIO_MIN = 0.3;
export const PEEK_DOCK_RATIO_MAX = 0.7;
export const PEEK_DOCK_RATIO_DEFAULT = 0.46;
/** 宽度滑块的步进（比例）：1%。 */
export const PEEK_DOCK_RATIO_STEP = 0.01;

export interface PeekDockSettings {
  side: PeekDockSide;
  ratio: number;
}

export const DEFAULT_PEEK_DOCK_SETTINGS: PeekDockSettings = {
  side: PEEK_DOCK_SIDE.LEFT,
  ratio: PEEK_DOCK_RATIO_DEFAULT,
};

export function clampPeekDockRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return PEEK_DOCK_RATIO_DEFAULT;
  return Math.min(PEEK_DOCK_RATIO_MAX, Math.max(PEEK_DOCK_RATIO_MIN, ratio));
}

function isPeekDockSide(value: unknown): value is PeekDockSide {
  return value === PEEK_DOCK_SIDE.LEFT || value === PEEK_DOCK_SIDE.RIGHT;
}

export function peekDockFromPrefValues(values: PrefValues): PeekDockSettings {
  const side = values[PREF_KEY_CHAT_PEEK_SIDE];
  const rawRatio = values[PREF_KEY_CHAT_PEEK_RATIO];
  const ratio = rawRatio === undefined ? Number.NaN : Number(rawRatio);
  return {
    side: isPeekDockSide(side) ? side : DEFAULT_PEEK_DOCK_SETTINGS.side,
    ratio: clampPeekDockRatio(ratio),
  };
}

export function readPeekDockSettings(): PeekDockSettings {
  return peekDockFromPrefValues(useUiPreferences.getState().values);
}

export function writePeekDockSettings(settings: PeekDockSettings): void {
  const { set } = useUiPreferences.getState();
  set(PREF_KEY_CHAT_PEEK_SIDE, settings.side);
  set(PREF_KEY_CHAT_PEEK_RATIO, String(clampPeekDockRatio(settings.ratio)));
}
