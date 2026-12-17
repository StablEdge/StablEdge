/**
 * 本人的名字（Q-315）：显示名按「真名 > 昵称 > 用户名」，规则见 `entities/person`。
 *
 * - 真名：UB login / me 的 `user.real_name`。个人账号的这一项就是用户在资料里自己填的名字。
 * - 昵称：当前企业上下文的 `nickname`；个人账号没有。
 *
 * - 会话提交时手里没有真名（恢复会话、接管宿主会话、切企业时还没拉到）就补拉一次 `op=me`；
 *   密码登录的应答本身带当时的 `user.real_name`，不重复拉。
 * - 真名可能在桌面端之外被改（网页 / 手机改资料、实名认证后跟随证件姓名）：窗口重新获得焦点时，
 *   距上次拉取满 {@link SELF_NAME_REFRESH_INTERVAL_MS} 再拉一次，以 UB 为准覆盖（包括改成空）。
 * 拉到之前显示名回退到昵称、用户名；拉取失败只记日志、有限次重试，不报错。退出登录时作废在途拉取。
 */
import { authManager } from "../api/auth";
import { ensureHostToken } from "../api/auth/hostCredentials";
import { opMe, type CompanyContext } from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import type { UserProfile } from "../entities/auth/types";
import { personDisplayName } from "../entities/person";
import { logger } from "../platform/log";
import { EMPTY_PROFILE } from "./authStoreSupport";
import type { AuthGet, AuthSet } from "./authStoreTypes";

/** 窗口重新获得焦点时，距上次拉取至少隔这么久才再拉。 */
export const SELF_NAME_REFRESH_INTERVAL_MS = 5 * 60_000;
/** 焦点来回切换时合并成一次。 */
export const SELF_NAME_FOCUS_DEBOUNCE_MS = 1_000;
/** 拉取失败后的重试间隔；用完就等下一次会话提交或焦点刷新。 */
export const SELF_NAME_RETRY_DELAYS_MS: readonly number[] = [5_000, 30_000];

/** 每发起一次拉取加一；回来时不是最新一次就丢掉，避免旧结果盖掉新结果。 */
let generation = 0;
/** 上次发起拉取的时间（焦点刷新节流用）。 */
let lastAttemptAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** 会话提交时的档案：真名先用传入的值（随后以 `op=me` 为准），昵称跟当前企业走。 */
export function sessionProfile(
  realName: string | undefined,
  company: CompanyContext | null,
): UserProfile {
  return { ...EMPTY_PROFILE, realName: realName ?? "", nickname: company?.nickname ?? "" };
}

type TokenSource = () => Promise<string>;

function cancelRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}

/** 结果已作废（退出、换了账号或有更新的一次拉取）；不算失败，不重试。 */
const STALE = Symbol("self-name-stale");

function fetchRealName(set: AuthSet, userUuid: string, token: TokenSource, attempt: number): void {
  cancelRetry();
  const current = ++generation;
  lastAttemptAt = Date.now();
  // 判定都在 Promise 链里做：任何同步抛出都落到 catch，拉取绝不影响会话提交，也不留未处理的拒绝。
  void Promise.resolve()
    .then(token)
    .then((access) =>
      opMe({ baseUrl: apiClient.baseUrl, token: access, deviceId: authManager.deviceId }),
    )
    .then(({ realName }) => {
      if (current !== generation || authManager.getUserUuid() !== userUuid) throw STALE;
      set((state) =>
        state.profile.realName === realName ? {} : { profile: { ...state.profile, realName } },
      );
    })
    .catch((e: unknown) => {
      if (e === STALE) return;
      logger.warn("[auth] fetch self real name failed", e);
      const delay = SELF_NAME_RETRY_DELAYS_MS[attempt];
      if (current !== generation || delay === undefined) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (current === generation) fetchRealName(set, userUuid, token, attempt + 1);
      }, delay);
    });
}

/**
 * 补拉真名。`userAccess` 是会话提交时的 user-first token；重试时它可能已过期，改向宿主要一份有效的。
 */
export function fillRealNameLater(set: AuthSet, userUuid: string, userAccess: string): void {
  let first = true;
  fetchRealName(
    set,
    userUuid,
    async () => {
      if (first && userAccess) {
        first = false;
        return userAccess;
      }
      return (await ensureHostToken({ userFirst: true })).token;
    },
    0,
  );
}

/** 退出登录：作废在途的拉取和重试，下次登录重新计时。 */
export function forgetSelfNames(): void {
  generation += 1;
  lastAttemptAt = 0;
  cancelRetry();
}

/**
 * 窗口重新获得焦点时按需刷新真名（防抖 + 至少隔 {@link SELF_NAME_REFRESH_INTERVAL_MS}）。
 * 返回卸载函数；没有 window（测试 / 非浏览器环境）时什么都不做。
 */
export function installSelfNameFocusRefresh(get: AuthGet, set: AuthSet): () => void {
  if (typeof window === "undefined") return () => {};
  let debounce: ReturnType<typeof setTimeout> | null = null;
  const refresh = () => {
    debounce = null;
    if (!get().isAuthenticated) return;
    if (Date.now() - lastAttemptAt < SELF_NAME_REFRESH_INTERVAL_MS) return;
    const userUuid = authManager.getUserUuid();
    if (!userUuid) return;
    fetchRealName(set, userUuid, async () => (await ensureHostToken({ userFirst: true })).token, 0);
  };
  const onFocus = () => {
    if (debounce !== null) clearTimeout(debounce);
    debounce = setTimeout(refresh, SELF_NAME_FOCUS_DEBOUNCE_MS);
  };
  window.addEventListener("focus", onFocus);
  return () => {
    window.removeEventListener("focus", onFocus);
    if (debounce !== null) clearTimeout(debounce);
  };
}

/** 本人显示名；三项都空时为空串，由调用方给兜底文案。 */
export function selfDisplayName(profile: UserProfile, username: string | null): string {
  return personDisplayName({
    realName: profile.realName,
    nickname: profile.nickname,
    username,
  });
}
