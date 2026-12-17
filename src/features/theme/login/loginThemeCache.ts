/**
 * 设备级登录页主题的首帧小变量（方案 4.1「设备级登录页主题」）：启动画面底色与登录页 token，
 * 存在全局 localStorage 键 `se_login_theme_cache_v1`（不按账号隔离，登录前就要用）。
 *
 * - 只是缓存：真值在 `<config_dir>/login-theme`，每次 `ui_login_theme_get` 回来都按真值重写；
 *   回到官方（get 返回 null）时删掉。超过 16 KB 不存。
 * - 只用于「`ui_login_theme_get` 还没回来」的那一小段：启动画面先铺底色、登录页先套 token。
 */
import type { LoginThemePayload, ModeTokens } from "../../../generated/commands";
import { STORAGE_KEY } from "../../../platform/storage";
import { createCrashGuard } from "../runtime/crashGuard";

export const LOGIN_THEME_CACHE_MAX_BYTES = 16 * 1024;
const CACHE_VERSION = 1;

export interface SplashBackgroundPair {
  light: string | null;
  dark: string | null;
}

export interface LoginThemeCache {
  v: typeof CACHE_VERSION;
  themeId: string;
  setAtMs: number;
  splashBackground: SplashBackgroundPair;
  tokens: ModeTokens | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parse(raw: string | null): LoginThemeCache | null {
  if (!raw || raw.length > LOGIN_THEME_CACHE_MAX_BYTES) return null;
  try {
    const value = JSON.parse(raw) as Partial<LoginThemeCache> | null;
    if (value?.v !== CACHE_VERSION || typeof value.themeId !== "string") return null;
    const tokens = value.tokens && typeof value.tokens === "object" ? value.tokens : null;
    return {
      v: CACHE_VERSION,
      themeId: value.themeId,
      setAtMs: typeof value.setAtMs === "number" ? value.setAtMs : 0,
      splashBackground: {
        light: text(value.splashBackground?.light),
        dark: text(value.splashBackground?.dark),
      },
      tokens: tokens ? { light: tokens.light ?? {}, dark: tokens.dark ?? {} } : null,
    };
  } catch {
    return null;
  }
}

/** 只序列化，不写；超限返回 null。导出给单测。 */
export function serializeLoginThemeCache(payload: LoginThemePayload): string | null {
  const { manifest } = payload;
  const value: LoginThemeCache = {
    v: CACHE_VERSION,
    themeId: payload.themeId,
    setAtMs: payload.setAtMs,
    splashBackground: {
      light: text(manifest.splash?.background?.light),
      dark: text(manifest.splash?.background?.dark),
    },
    tokens: manifest.login?.tokens ?? null,
  };
  const raw = JSON.stringify(value);
  return raw.length > LOGIN_THEME_CACHE_MAX_BYTES ? null : raw;
}

export function readLoginThemeCache(): LoginThemeCache | null {
  try {
    return parse(localStorage.getItem(STORAGE_KEY.SE_LOGIN_THEME_CACHE_V1));
  } catch {
    return null;
  }
}

/** 按 get 回来的真值重写；`null`（官方）或超限时删掉。 */
export function writeLoginThemeCache(payload: LoginThemePayload | null): void {
  const raw = payload ? serializeLoginThemeCache(payload) : null;
  try {
    if (raw) localStorage.setItem(STORAGE_KEY.SE_LOGIN_THEME_CACHE_V1, raw);
    else localStorage.removeItem(STORAGE_KEY.SE_LOGIN_THEME_CACHE_V1);
  } catch {
    // 存储不可用：只是少了首帧缓存。
  }
}

/** 设备级登录页主题的启动崩溃计数（方案 4.5）：连续两次套完登录页主题 10 秒内崩溃就回官方。 */
export const loginThemeCrashGuard = createCrashGuard({
  get: () => localStorage.getItem(STORAGE_KEY.SE_LOGIN_THEME_CRASH_GUARD_V1),
  set: (value) => localStorage.setItem(STORAGE_KEY.SE_LOGIN_THEME_CRASH_GUARD_V1, value),
  remove: () => localStorage.removeItem(STORAGE_KEY.SE_LOGIN_THEME_CRASH_GUARD_V1),
});

/** 合法的 CSS 颜色才用（manifest 里的值已由宿主校验，这里再挡一层）。 */
export function safeCssColor(value: string | null | undefined): string | null {
  if (!value) return null;
  const css = globalThis.CSS;
  if (typeof css?.supports === "function") return css.supports("color", value) ? value : null;
  return /^#[0-9a-f]{3,8}$/i.test(value) ? value : null;
}
