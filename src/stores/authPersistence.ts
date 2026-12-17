import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { STORAGE_KEY } from "../platform/storage";
import type { AuthSession } from "../generated/commands";

export type { AuthSession };

/**
 * Legacy `SavedAuth` 形状（P2-4 迁移前的 localStorage 格式）。
 *
 * 仅在一次性迁移路径中使用；正常读写走 keyring `AuthSession`。
 */
interface LegacySavedAuth {
  token: string;
  username: string;
  savedAt: number;
  refreshToken?: string;
}

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function normalizedSavedAtMs(savedAt: number): number {
  // 早期宿主 broker 曾把 Unix 秒写进名为 savedAt 的字段；兼容这些已落盘会话。
  return savedAt > 0 && savedAt < 10_000_000_000 ? savedAt * 1000 : savedAt;
}

export function storedSessionExpiresAtMs(session: AuthSession): number {
  if (session.refreshExpiresAt) {
    const parsed = Date.parse(session.refreshExpiresAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  // 老 keyring 没有服务端截止时间时保守沿用原 7 天规则，不擅自延长凭据。
  return normalizedSavedAtMs(session.savedAt) + SEVEN_DAYS_MS;
}

export function canRestoreStoredSession(session: AuthSession, now = Date.now()): boolean {
  return now <= storedSessionExpiresAtMs(session);
}

// ── 登录历史（非凭据，保留在 localStorage） ────────────────────

export function loadHistory(): string[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY.SE_LOGIN_HISTORY) || "[]");
  } catch {
    return [];
  }
}

export function saveHistory(username: string) {
  const list = loadHistory().filter((u) => u !== username);
  list.unshift(username);
  localStorage.setItem(STORAGE_KEY.SE_LOGIN_HISTORY, JSON.stringify(list.slice(0, 10)));
}

// ── Keyring session（P2-4 正常路径） ─────────────────────────

export async function saveSession(session: AuthSession): Promise<void> {
  await invokeCmd(CMD.AUTH_SAVE_SESSION, { session });
}

export async function loadSession(): Promise<AuthSession | null> {
  return await invokeCmd(CMD.AUTH_LOAD_SESSION);
}

export async function clearSession(): Promise<void> {
  await invokeCmd(CMD.AUTH_CLEAR_SESSION);
}

export function markSessionInvalidated(): void {
  try {
    localStorage.setItem(STORAGE_KEY.SE_AUTH_SESSION_INVALIDATED, "1");
  } catch {
    /* noop */
  }
}

export function clearSessionInvalidated(): void {
  try {
    localStorage.removeItem(STORAGE_KEY.SE_AUTH_SESSION_INVALIDATED);
  } catch {
    /* noop */
  }
}

export function isSessionInvalidated(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY.SE_AUTH_SESSION_INVALIDATED) === "1";
  } catch {
    return false;
  }
}

// ── Legacy localStorage 迁移（P2-4 一次性） ─────────────────

/**
 * 扫描 legacy localStorage 凭据键，若命中且未过期则迁入 keyring 并清除本地副本。
 *
 * 调用时机：`tryRestoreSession` 启动时调一次。迁移完成后再次调用是 noop。
 *
 * 退役：最早 0.5.0，连同 `STORAGE_KEY.SE_AUTH*` legacy 键一起删除。
 */
export async function migrateLegacyToKeyring(): Promise<AuthSession | null> {
  let legacy: LegacySavedAuth | null = null;

  try {
    const raw = localStorage.getItem(STORAGE_KEY.SE_AUTH);
    if (raw) legacy = JSON.parse(raw);
  } catch {
    /* noop */
  }

  let token = legacy?.token ?? null;
  if (!token) {
    try {
      token = localStorage.getItem(STORAGE_KEY.SE_AUTH_TOKEN);
    } catch {
      /* noop */
    }
  }

  let refreshToken = legacy?.refreshToken ?? null;
  if (!refreshToken) {
    try {
      refreshToken = localStorage.getItem(STORAGE_KEY.SE_REFRESH_TOKEN);
    } catch {
      /* noop */
    }
  }

  if (!token) return null;

  const savedAt = legacy?.savedAt ?? Date.now();
  if (Date.now() - normalizedSavedAtMs(savedAt) > SEVEN_DAYS_MS) {
    clearLegacyLocalStorage();
    return null;
  }

  const session: AuthSession = {
    accessToken: token,
    refreshToken: refreshToken ?? undefined,
    username: legacy?.username ?? undefined,
    savedAt,
    refreshExpiresAt: undefined,
  };

  try {
    await saveSession(session);
  } catch {
    return null;
  }

  clearLegacyLocalStorage();
  return session;
}

/** P2-4 legacy migration: 清除 localStorage 中的凭据键。 */
export function clearLegacyLocalStorage(): void {
  try {
    localStorage.removeItem(STORAGE_KEY.SE_AUTH_TOKEN);
  } catch {
    /* noop */
  }
  try {
    localStorage.removeItem(STORAGE_KEY.SE_AUTH);
  } catch {
    /* noop */
  }
  try {
    localStorage.removeItem(STORAGE_KEY.SE_REFRESH_TOKEN);
  } catch {
    /* noop */
  }
}
