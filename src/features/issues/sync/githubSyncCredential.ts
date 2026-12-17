/**
 * 任务同步里 GitHub 凭据的展示状态。GitHub 的任务同步只认代码托管账号（github.com），
 * 宿主已经算好后台同步实际会用哪个账号（`IssueSyncPlatformInfo.githubCredential`），
 * 这里只把它换成界面要显示的几种情况。不碰 store 与 IPC，便于单测。
 */
import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import { GITHUB_CREDENTIAL_KIND } from "../intake/constants";
import { ISSUE_SYNC_I18N_PREFIX, ISSUE_SYNC_PLATFORM } from "./constants";

export const GITHUB_SYNC_CREDENTIAL = {
  /** 在用代码托管账号。 */
  FORGE: "forge",
  /** 没有能用的代码托管账号（没连过，或账号的令牌缺失）。 */
  MISSING: "missing",
  /** 账号索引或钥匙串读不了，说不准。 */
  UNKNOWN: "unknown",
} as const;
export type GithubSyncCredentialState =
  (typeof GITHUB_SYNC_CREDENTIAL)[keyof typeof GITHUB_SYNC_CREDENTIAL];

export interface GithubSyncCredential {
  state: GithubSyncCredentialState;
  login: string | null;
  /** 代码托管里有 github.com 账号，但它的令牌缺失。 */
  forgeTokenMissing: boolean;
}

export interface GithubCredentialText {
  key: string;
  params?: { login: string };
}

const P = `${ISSUE_SYNC_I18N_PREFIX}.credentials.github`;

/** GitHub 平台的凭据状态；其它平台没有这个概念，返回 `null`。 */
export function githubSyncCredential(info: IssueSyncPlatformInfo): GithubSyncCredential | null {
  if (info.platform !== ISSUE_SYNC_PLATFORM.GITHUB) return null;
  const view = info.githubCredential ?? null;
  const login = view?.login?.trim() || null;
  const forgeTokenMissing = view?.forgeTokenMissing ?? false;
  const of = (state: GithubSyncCredentialState): GithubSyncCredential => ({
    state,
    login,
    forgeTokenMissing,
  });
  switch (view?.kind) {
    case GITHUB_CREDENTIAL_KIND.FORGE:
      return of(GITHUB_SYNC_CREDENTIAL.FORGE);
    case GITHUB_CREDENTIAL_KIND.UNKNOWN:
      return of(GITHUB_SYNC_CREDENTIAL.UNKNOWN);
    default:
      // `none`，或宿主没带这个字段：都按没有可用账号处理。
      return of(GITHUB_SYNC_CREDENTIAL.MISSING);
  }
}

/** 有能直接用于同步的代码托管账号。 */
export function usesForgeAccount(info: IssueSyncPlatformInfo): boolean {
  return githubSyncCredential(info)?.state === GITHUB_SYNC_CREDENTIAL.FORGE;
}

/** 状态行：有没有可用的账号、以谁的身份。 */
export function githubCredentialLabel(credential: GithubSyncCredential): GithubCredentialText {
  const { state, login } = credential;
  if (state !== GITHUB_SYNC_CREDENTIAL.FORGE) return { key: `${P}.${state}` };
  return login ? { key: `${P}.${state}`, params: { login } } : { key: `${P}.${state}Bare` };
}

export interface GithubCredentialHint {
  key: string;
  /** 需要用户处理（代码托管账号令牌缺失），用警示样式。 */
  warn: boolean;
}

/** 状态行下面的一句说明；没什么可说时为 `null`。 */
export function githubCredentialHint(
  credential: GithubSyncCredential,
): GithubCredentialHint | null {
  const { state, forgeTokenMissing } = credential;
  if (state === GITHUB_SYNC_CREDENTIAL.FORGE) return null;
  if (forgeTokenMissing) return { key: `${P}.hint.forgeTokenMissing`, warn: true };
  return state === GITHUB_SYNC_CREDENTIAL.MISSING
    ? { key: `${P}.hint.missing`, warn: false }
    : null;
}

/** 「去代码托管账号」按钮的文案：已在用账号时是管理，否则是去连接。 */
export function githubForgeActionKey(credential: GithubSyncCredential): string {
  return credential.state === GITHUB_SYNC_CREDENTIAL.FORGE ? `${P}.manageForge` : `${P}.openForge`;
}
