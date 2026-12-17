/**
 * 提交个人会话（Q-305，对齐稿 §2）：一家企业都没有的账号直接以个人身份登录。
 *
 * 和企业会话的区别：
 * - 宿主身份 `principalKind: "personal"`、`tenantId: "personal"`，旧账号 ID 与签发方从 user token 取；
 * - 移交宿主时企业 token、企业 ID 都传 null；
 * - **不因为准入结果拦登录**：DAB 个人对话开关关着时权益是 403 `PERSONAL_CHAT_NOT_ENABLED`，
 *   只在界面上提示（见 `ThreadComposerNotice`），权益由 `syncEntitlementFromCompany(null)` 去拉。
 *
 * 不引用 `authStoreContext`（它反过来用本文件），失败收尾由调用方传入。
 */
import { authManager } from "../api/auth";
import { clearLegacyLocalStorage, clearSessionInvalidated, loadHistory } from "./authPersistence";
import { PERSONAL_TENANT_ID, PRINCIPAL_KIND } from "./authPrincipal";
import {
  handOffHostSession,
  scopeFailureMessage,
  setHostActiveIdentity,
  type SessionHandoff,
} from "./authScopeCommit";
import { fillRealNameLater, sessionProfile } from "./authSelfNames";
import { CREDENTIALS_IDLE } from "./authStoreSupport";
import type { AuthSet } from "./authStoreTypes";

export interface PersonalSessionParams {
  userUuid: string;
  userAccess: string;
  handoff: SessionHandoff;
  username: string;
  /** 不带时会补拉 `op=me`（Q-315，见 `authSelfNames`）。 */
  realName?: string;
}

export function createPersonalSessionPersister(deps: {
  set: AuthSet;
  applyActiveIdentity: () => Promise<void>;
  /** 作用域已开始改动后失败：撤宿主会话、清 keyring 与身份、回登录页并显示 `message`。 */
  failClosed: (message: string) => Promise<void>;
}) {
  /** 返回 false 表示没有账号主键（不动作用域）；作用域改动中途失败会收尾后原样抛出。 */
  return async function persistPersonalSession(params: PersonalSessionParams): Promise<boolean> {
    const userId = params.userUuid.trim();
    if (!userId) return false;
    try {
      await setHostActiveIdentity({
        userId,
        tenantId: PERSONAL_TENANT_ID,
        token: params.userAccess,
        username: params.username,
        principalKind: PRINCIPAL_KIND.PERSONAL,
      });
      await deps.applyActiveIdentity();
      await handOffHostSession(params.handoff, {
        userUuid: userId,
        username: params.username,
        userAccess: params.userAccess,
        enterpriseAccess: null,
        companyUuid: null,
        companyUserUuid: null,
      });
      clearSessionInvalidated();
      clearLegacyLocalStorage();
      authManager.commitPersonalSession({
        userAccess: params.userAccess,
        username: params.username,
        userUuid: userId,
      });
      deps.set({
        isAuthenticated: true,
        username: params.username,
        error: "",
        loginHistory: loadHistory(),
        companies: [],
        activeCompany: null,
        logoutFailure: null,
        profile: sessionProfile(params.realName, null),
        pendingUsername: "",
        ...CREDENTIALS_IDLE,
        principalKind: PRINCIPAL_KIND.PERSONAL,
      });
      if (params.realName === undefined) fillRealNameLater(deps.set, userId, params.userAccess);
      return true;
    } catch (e) {
      await deps.failClosed(scopeFailureMessage(e));
      throw e;
    }
  };
}
