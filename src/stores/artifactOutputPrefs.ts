import { captureAccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCommand } from "../platform/invoke";
import { logger } from "../platform/log";
import { STORAGE_KEY } from "../platform/storage";
import { useUiPreferences } from "./uiPreferencesStore";

/**
 * 有新产物时的两种提醒；都关掉时入口只摇一下。所有对话共用一套。
 * 0.4.6 起和「产物展示」的两个主开关一样存 ui_pref（"1" / "0"，缺省开启），
 * 旧版存在 localStorage `se_artifact_reminders_v1`，由 {@link migrateLegacyArtifactReminders} 搬过来。
 */
export interface ArtifactReminderPrefs {
  /** 大窗口收起时，在入口旁弹出本对话新产物的小窗。 */
  peek: boolean;
  /** 入口图标亮蓝点。 */
  badge: boolean;
}

export const DEFAULT_ARTIFACT_REMINDERS: ArtifactReminderPrefs = { peek: true, badge: true };

const PINNED_VALUE = "1";

export function readArtifactPinned(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY.SE_ARTIFACT_DRAWER_PINNED_V1) === PINNED_VALUE;
  } catch {
    return false;
  }
}

export function writeArtifactPinned(pinned: boolean): void {
  try {
    if (pinned) localStorage.setItem(STORAGE_KEY.SE_ARTIFACT_DRAWER_PINNED_V1, PINNED_VALUE);
    else localStorage.removeItem(STORAGE_KEY.SE_ARTIFACT_DRAWER_PINNED_V1);
  } catch {
    // 存不下只影响下次打开时是否默认常驻，不影响本次使用。
  }
}

export const PREF_KEY_ARTIFACTS_REMINDER_PEEK = "artifacts.reminderPeek";
export const PREF_KEY_ARTIFACTS_REMINDER_BADGE = "artifacts.reminderBadge";
const PREF_KEYS: Record<keyof ArtifactReminderPrefs, string> = {
  peek: PREF_KEY_ARTIFACTS_REMINDER_PEEK,
  badge: PREF_KEY_ARTIFACTS_REMINDER_BADGE,
};
const PREF_ON = "1";
const PREF_OFF = "0";
const REMINDER_FIELDS = Object.keys(PREF_KEYS) as (keyof ArtifactReminderPrefs)[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** ui_pref → 提醒开关；只有写入 "0" 才算关闭。 */
export function remindersFromPrefs(values: Record<string, string>): ArtifactReminderPrefs {
  return {
    peek: values[PREF_KEYS.peek] !== PREF_OFF,
    badge: values[PREF_KEYS.badge] !== PREF_OFF,
  };
}

/** 两个提醒键的原始值有没有变；别的偏好变了不算。 */
export function reminderPrefsChanged(
  next: Record<string, string>,
  prev: Record<string, string>,
): boolean {
  return REMINDER_FIELDS.some((field) => next[PREF_KEYS[field]] !== prev[PREF_KEYS[field]]);
}

export function readArtifactReminders(): ArtifactReminderPrefs {
  return remindersFromPrefs(useUiPreferences.getState().values);
}

export function writeArtifactReminders(prefs: ArtifactReminderPrefs): void {
  const ui = useUiPreferences.getState();
  for (const field of REMINDER_FIELDS) ui.set(PREF_KEYS[field], prefs[field] ? PREF_ON : PREF_OFF);
}

/** 旧版 localStorage 里的值；缺字段或类型不对的字段不搬，整份坏了返回空。 */
function parseLegacy(raw: string): Partial<ArtifactReminderPrefs> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Partial<ArtifactReminderPrefs> = {};
    for (const field of REMINDER_FIELDS) {
      const value = parsed[field];
      if (typeof value === "boolean") out[field] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 把旧版 localStorage 的提醒开关搬到 ui_pref，可以重复执行：
 * 1. ui_pref 里已有值的键不覆盖（上次搬到一半、或用户已在新版改过）；
 * 2. 先等 ui_pref 落盘成功，再删 localStorage 旧值——中途退出旧值还在，下次启动接着搬。
 * 偏好没读回来、没有账号作用域或写入失败时什么都不删，留到下次。
 */
export async function migrateLegacyArtifactReminders(): Promise<void> {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY.SE_ARTIFACT_REMINDERS_V1);
  } catch {
    return;
  }
  if (raw === null || !useUiPreferences.getState().loaded) return;
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  const legacy = parseLegacy(raw);
  const values = useUiPreferences.getState().values;
  const written: Record<string, string> = {};
  try {
    for (const field of REMINDER_FIELDS) {
      const value = legacy[field];
      const key = PREF_KEYS[field];
      if (value === undefined || values[key] !== undefined) continue;
      written[key] = value ? PREF_ON : PREF_OFF;
      await invokeCommand<void>(CMD.UI_PREF_SET, { key, value: written[key], scopeToken });
    }
  } catch (error) {
    logger.warn("产物提醒开关迁移到 ui_pref 失败，下次启动再试", error);
    return;
  }
  if (Object.keys(written).length > 0) {
    useUiPreferences.setState((s) => ({ values: { ...written, ...s.values } }));
  }
  try {
    localStorage.removeItem(STORAGE_KEY.SE_ARTIFACT_REMINDERS_V1);
  } catch {
    // 删不掉下次再跑一遍：ui_pref 已有值的键不会被覆盖。
  }
}
