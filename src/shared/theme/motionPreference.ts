/**
 * 「动效」设置（设置 › 通用，Q-286-4）：跟随系统 / 始终开启。
 * 选「始终开启」时在 `<html>` 上挂 MOTION_FORCED_ATTR，CSS、Tailwind 变体和 prefersReducedMotion()
 * 都按它放开动效；默认跟随系统，行为与没有这项设置时一致。
 */
import { MOTION_FORCED_ATTR } from "../ui/motion/constants";

export const MOTION_PREF_SYSTEM = "system";
export const MOTION_PREF_ALWAYS = "always";
export const MOTION_PREFERENCES = [MOTION_PREF_SYSTEM, MOTION_PREF_ALWAYS] as const;
export type MotionPreference = (typeof MOTION_PREFERENCES)[number];
export const MOTION_PREF_DEFAULT: MotionPreference = MOTION_PREF_SYSTEM;

export function isMotionPreference(value: unknown): value is MotionPreference {
  return (MOTION_PREFERENCES as readonly unknown[]).includes(value);
}

/** 存档里读出的两项动效字段：非法值或旧存档没有字段时回落默认。 */
export function resolvePersistedMotion(saved: {
  motionPreference?: unknown;
  motionOffNoticeDismissed?: unknown;
}): { motionPreference: MotionPreference; motionOffNoticeDismissed: boolean } {
  return {
    motionPreference: isMotionPreference(saved.motionPreference)
      ? saved.motionPreference
      : MOTION_PREF_DEFAULT,
    motionOffNoticeDismissed: saved.motionOffNoticeDismissed === true,
  };
}

/** 把设置映射到根节点属性（与 applyLowGraphics 同一做法）。 */
export function applyMotionPreference(
  pref: MotionPreference,
  root: HTMLElement | undefined = typeof document === "undefined"
    ? undefined
    : document.documentElement,
): void {
  if (!root) return;
  if (pref === MOTION_PREF_ALWAYS) root.setAttribute(MOTION_FORCED_ATTR, "");
  else root.removeAttribute(MOTION_FORCED_ATTR);
}
