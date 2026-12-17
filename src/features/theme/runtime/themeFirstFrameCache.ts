/**
 * 首帧防闪（方案 4.1）：当前主题的变量值在账号作用域存储里另存一份（`se_ui_theme_cache_v1`），
 * SkinBridge 挂载时同步先套上，`ui_theme_load` 回来再按真值校正。
 *
 * - 只存变量键值（token 与字号偏移），不存图片、字体，超过 16 KB 就不存。
 * - 只是缓存：真值在 `<user_root>/themes`；回到官方主题、宿主 load 失败时删掉。
 * - 键经 `scopedLocalStorage` 按账号隔离，B 账号启动不会闪出 A 账号的主题；换账号时内存里
 *   读到的那份由 `rehydrateThemeFirstFrameCache` 重读（`resetUserStores` 里调）。
 */
import type { ModeTokens, ThemePayload } from "../../../generated/commands";
import { PERSIST_KEY } from "../../../platform/storage";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { normalizeTypeOffset, type TypeScaleOffset } from "./typeScaleOffset";

export const THEME_CACHE_MAX_BYTES = 16 * 1024;
const CACHE_VERSION = 1;

export interface ThemeFirstFrameCache {
  v: typeof CACHE_VERSION;
  themeId: string;
  revision: number;
  tokens: ModeTokens;
  typeOffset: TypeScaleOffset | null;
}

/** undefined = 还没读过；null = 读过、没有缓存。 */
let memory: ThemeFirstFrameCache | null | undefined;

function parse(raw: string | null): ThemeFirstFrameCache | null {
  if (!raw || raw.length > THEME_CACHE_MAX_BYTES) return null;
  try {
    const value = JSON.parse(raw) as Partial<ThemeFirstFrameCache> | null;
    if (
      value?.v !== CACHE_VERSION ||
      typeof value.themeId !== "string" ||
      typeof value.revision !== "number" ||
      !value.tokens ||
      typeof value.tokens !== "object"
    ) {
      return null;
    }
    return {
      v: CACHE_VERSION,
      themeId: value.themeId,
      revision: value.revision,
      tokens: { light: value.tokens.light ?? {}, dark: value.tokens.dark ?? {} },
      typeOffset: normalizeTypeOffset(value.typeOffset ?? null),
    };
  } catch {
    return null;
  }
}

function safeRead(): string | null {
  try {
    return scopedLocalStorage.getItem(PERSIST_KEY.UI_THEME_CACHE_V1);
  } catch {
    return null;
  }
}

export function readThemeFirstFrameCache(): ThemeFirstFrameCache | null {
  if (memory === undefined) memory = parse(safeRead());
  return memory;
}

/** 换账号后重读当前账号那份。 */
export function rehydrateThemeFirstFrameCache(): void {
  memory = parse(safeRead());
}

/** 只序列化，不写；超限返回 null。导出给单测。 */
export function serializeThemeCache(payload: ThemePayload): string | null {
  const value: ThemeFirstFrameCache = {
    v: CACHE_VERSION,
    themeId: payload.themeId,
    revision: payload.revision,
    tokens: payload.manifest.tokens ?? { light: {}, dark: {} },
    typeOffset: normalizeTypeOffset(payload.manifest.typography?.offset),
  };
  const raw = JSON.stringify(value);
  return raw.length > THEME_CACHE_MAX_BYTES ? null : raw;
}

/** 按 load 回来的真值更新缓存；`null`（官方主题）或超限时删掉。 */
export function writeThemeFirstFrameCache(payload: ThemePayload | null): void {
  const raw = payload ? serializeThemeCache(payload) : null;
  memory = raw ? parse(raw) : null;
  try {
    if (raw) scopedLocalStorage.setItem(PERSIST_KEY.UI_THEME_CACHE_V1, raw);
    else scopedLocalStorage.removeItem(PERSIST_KEY.UI_THEME_CACHE_V1);
  } catch {
    // 存储满或不可用：只是少了首帧缓存。
  }
}

/** 退出登录 / 换账号：只丢内存那份，磁盘上的按账号隔离、留给该账号下次启动。 */
export function forgetThemeFirstFrameCache(): void {
  memory = undefined;
}
