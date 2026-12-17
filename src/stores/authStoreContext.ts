import { authManager } from "../api/auth";
import { revokeHostSession } from "../api/auth/hostCredentials";
import {
  opLogout,
  opSwitchCompany,
  UserBackendError,
  type CompanyContext,
} from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import { CMD } from "../platform/commands";
import { ERROR_CODE } from "../platform/errorCodes";
import { CommandError, invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import { clearAccountScopeToken, installAccountScopeToken } from "../platform/accountScope";
import {
  clearLegacyLocalStorage,
  clearSession,
  clearSessionInvalidated,
  loadHistory,
  markSessionInvalidated,
  saveHistory,
} from "./authPersistence";
import { clearSelectedCompany } from "./selectedCompany";
import { resetUserStores } from "./resetUserStores";
import {
  CREDENTIALS_IDLE,
  EMPTY_PROFILE,
  identityAfterCompany,
  isPendingExpired,
} from "./authStoreSupport";
import type { AuthGet, AuthSet } from "./authStoreTypes";
import { PRINCIPAL_KIND } from "./authPrincipal";
import { createPersonalSessionPersister } from "./authPersonalSession";
import { fillRealNameLater, forgetSelfNames, sessionProfile } from "./authSelfNames";
import {
  handOffHostSession,
  scopeFailureMessage,
  setHostActiveIdentity,
  type SessionHandoff,
} from "./authScopeCommit";
import type { PendingLoginSession } from "./authLogin";
import { tAuth } from "../i18n/t";
import { probeRestoredSession } from "./authSessionProbe";
import { fetchEntitlementWithToken } from "../api/entitlement";
import { primeEntitlementFromAdmission } from "./enterpriseEntitlementStore";
import * as establishment from "./companyEstablishmentFailure";

export class AgentAccessDeniedError extends Error {
  constructor(readonly companyName: string) {
    super("agent access denied");
    this.name = "AgentAccessDeniedError";
  }
}

function agentAccessDeniedMessage(companyName?: string): string {
  return companyName
    ? tAuth("error.agentAccessDenied", { company: companyName })
    : tAuth("error.generic");
}

export function createAuthStoreContext(set: AuthSet, get: AuthGet) {
  let loginAttempt = 0;
  let pendingLogin: PendingLoginSession | null = null;

  function clearPendingLogin(): void {
    pendingLogin = null;
  }

  function currentAttempt(): number {
    return pendingLogin?.attempt ?? 0;
  }

  async function applyActiveIdentity(): Promise<void> {
    clearAccountScopeToken();
    const result = await invokeCmd(CMD.AUTH_APPLY_ACTIVE_IDENTITY);
    installAccountScopeToken(result.scopeToken);
    if (result.changed) {
      try {
        await resetUserStores();
      } finally {
        set({ scopeRevision: result.revision });
      }
    } else {
      set({ scopeRevision: result.revision });
    }
  }

  async function clearStoredSession(): Promise<boolean> {
    markSessionInvalidated();
    clearLegacyLocalStorage();
    try {
      await clearSession();
      clearSessionInvalidated();
      return true;
    } catch (e) {
      logger.warn("[auth] clear stored session failed", e);
      return false;
    }
  }

  async function clearActiveIdentity(): Promise<boolean> {
    try {
      clearAccountScopeToken();
      const result = await invokeCmd(CMD.AUTH_CLEAR_ACTIVE_IDENTITY);
      installAccountScopeToken(result.scopeToken);
      set({ scopeRevision: result.revision });
      return true;
    } catch (e) {
      logger.warn("[auth] clear active identity failed", e);
      return false;
    }
  }

  async function failClosedAfterScopeMutation(message: string): Promise<void> {
    loginAttempt += 1;
    clearPendingLogin();
    markSessionInvalidated();
    try {
      // 会话可能已经移交宿主。只清 keyring 是不够的：宿主仍会按内存里的会话继续给
      // Sidecar 签发租约，于是被拦在 UI 之外的用户，其在跑的流还能接着访问 DAB。
      await revokeHostSession("scope mutation failed");
    } catch (e) {
      logger.warn("[auth] fail-closed host revoke failed", e);
    }
    let sessionCleared = true;
    try {
      await clearSession();
    } catch (e) {
      sessionCleared = false;
      logger.warn("[auth] fail-closed session cleanup failed", e);
    }
    // keyring 删除失败时保留 Host identity，阻断层重试才能定位原账号槽（凭据已卸下，UI 已全屏阻断）。
    const identityCleared = sessionCleared ? await clearActiveIdentity() : false;
    clearSelectedCompany();
    authManager.detachSession();
    try {
      await resetUserStores();
    } catch (e) {
      logger.warn("[auth] fail-closed store reset failed", e);
    }
    forgetSelfNames();
    set({
      isAuthenticated: false,
      username: "",
      profile: { ...EMPTY_PROFILE },
      companies: [],
      activeCompany: null,
      principalKind: null,
      pendingUsername: "",
      logoutFailure: sessionCleared && identityCleared ? null : tAuth("logout.cleanupFailed"),
      ...CREDENTIALS_IDLE,
      error: message,
    });
  }

  /** 提交一份已建立的企业会话：切 Host 作用域、移交宿主、更新 UI（`handoff` 见 `SessionHandoff`）。 */
  async function persistCompanySession(params: {
    userUuid: string;
    userAccess: string;
    handoff: SessionHandoff;
    username: string;
    company: CompanyContext;
    enterpriseToken: string;
    companies: CompanyContext[];
    /** 不带时会补拉 `op=me`（Q-315，见 `authSelfNames`）。 */
    realName?: string;
  }): Promise<boolean> {
    const identity = identityAfterCompany(params.userUuid, params.company, params.enterpriseToken);
    if (!identity.userId) {
      return false;
    }
    const entitlement = await fetchEntitlementWithToken(params.enterpriseToken);
    if (!entitlement.canUseAgent) {
      throw new AgentAccessDeniedError(
        params.company.companyName || params.company.shortName || params.company.companyUuid,
      );
    }
    let scopeMutationStarted = false;
    try {
      scopeMutationStarted = true;
      await setHostActiveIdentity({
        userId: identity.userId,
        tenantId: identity.tenantId,
        token: params.enterpriseToken,
        username: params.username,
        principalKind: PRINCIPAL_KIND.ENTERPRISE,
      });
      await applyActiveIdentity();
      await handOffHostSession(params.handoff, {
        userUuid: params.userUuid,
        username: params.username,
        userAccess: params.userAccess,
        enterpriseAccess: params.enterpriseToken,
        companyUuid: params.company.companyUuid,
        companyUserUuid: params.company.companyUserUuid,
      });
      clearSessionInvalidated();
      clearLegacyLocalStorage();
      authManager.commitEnterpriseSession({
        userAccess: params.userAccess,
        enterpriseAccess: params.enterpriseToken,
        username: params.username,
        userUuid: params.userUuid,
        companies: params.companies,
        company: params.company,
      });
      primeEntitlementFromAdmission(params.userUuid, params.company, entitlement);
      set({
        isAuthenticated: true,
        username: params.username,
        error: "",
        loginHistory: loadHistory(),
        companies: params.companies,
        activeCompany: params.company,
        logoutFailure: null,
        profile: sessionProfile(params.realName, params.company),
        pendingUsername: "",
        ...CREDENTIALS_IDLE,
        principalKind: PRINCIPAL_KIND.ENTERPRISE,
      });
      if (params.realName === undefined) fillRealNameLater(set, params.userUuid, params.userAccess);
      return true;
    } catch (e) {
      if (scopeMutationStarted) await failClosedAfterScopeMutation(scopeFailureMessage(e));
      throw e;
    }
  }

  const persistPersonalSession = createPersonalSessionPersister({
    set,
    applyActiveIdentity,
    failClosed: failClosedAfterScopeMutation,
  });

  async function expirePendingToCredentials(error: string): Promise<void> {
    loginAttempt += 1;
    const refreshToken = pendingLogin?.refreshToken;
    const accessToken = pendingLogin?.accessToken;
    clearPendingLogin();
    try {
      // 这里**不能**走宿主撤销：pending 会话还没移交，前端是它唯一的持有者，宿主根本
      // 不知道这对 token 的存在。移交发生在 `persistCompanySession`，那之后的撤销才归
      // 宿主（见 `failClosedAfterScopeMutation`）。
      await opLogout({ refreshToken }, { baseUrl: apiClient.baseUrl, token: accessToken });
    } catch {
      /* 临时会话撤销失败不能把人钉在选择页 */
    }
    set({
      isAuthenticated: false,
      ...CREDENTIALS_IDLE,
      loginCandidates: [],
      error,
    });
  }

  async function selectPendingCompany(
    companyUserUuid: string,
    automatic = false,
  ): Promise<boolean> {
    const pending = pendingLogin;
    if (!pending) return false;
    const attempt = pending.attempt;
    const company = pending.companies.find((item) => item.companyUserUuid === companyUserUuid);
    if (!company) {
      set({ error: tAuth("error.switchCompanyFailed") });
      return false;
    }
    if (get().loginStage === "establishing_company") return false;

    set(
      automatic
        ? {
            // 单归属直接建立企业会话，继续停留在登录提交态，不能闪现“多归属选择”。
            loading: true,
            selectingCompanyUserUuid: null,
            error: "",
          }
        : {
            loginStage: "establishing_company",
            selectingCompanyUserUuid: companyUserUuid,
            error: "",
          },
    );
    let establishmentStage: establishment.EstablishmentStage = establishment.STAGE.SWITCH_COMPANY;
    try {
      const switched = await opSwitchCompany(
        {
          companyUserUuid: company.companyUserUuid,
          companyUuid: company.companyUuid,
        },
        {
          baseUrl: apiClient.baseUrl,
          token: pending.accessToken,
          deviceId: authManager.deviceId,
        },
      );
      if (attempt !== currentAttempt() || pendingLogin !== pending) return false;
      if (switched.company.companyUserUuid !== companyUserUuid) {
        throw new Error("company_user_uuid mismatch");
      }
      establishmentStage = establishment.STAGE.PERSIST_SESSION;
      saveHistory(pending.username);
      const persisted = await persistCompanySession({
        userUuid: pending.userUuid,
        userAccess: pending.accessToken,
        handoff: {
          refreshToken: pending.refreshToken,
          refreshExpiresAt: pending.refreshExpiresAt,
        },
        username: pending.username,
        company: switched.company,
        enterpriseToken: switched.accessToken,
        companies: pending.companies,
        realName: pending.realName,
      });
      if (attempt !== currentAttempt()) return false;
      if (!persisted) {
        await expirePendingToCredentials(tAuth("error.identityMissingBlocked"));
        return false;
      }
      clearPendingLogin();
      return true;
    } catch (e) {
      if (attempt !== currentAttempt() || pendingLogin !== pending) return false;
      if (e instanceof AgentAccessDeniedError) {
        await failClosedAfterScopeMutation(agentAccessDeniedMessage(e.companyName));
        return false;
      }
      logger.warn("[auth] select company failed", e);
      logger.info("[api:dev] company establishment failed", {
        stage: establishmentStage,
        errorType: e instanceof Error ? e.name : typeof e,
        businessCode: e instanceof UserBackendError ? e.code : null,
        httpStatus: e instanceof UserBackendError ? e.httpStatus : null,
        commandCode: CommandError.is(e) ? e.code : null,
      });
      const message = establishment.switchCompanyFailedMessage(establishmentStage, e);
      if (isPendingExpired(e)) {
        await expirePendingToCredentials(tAuth("error.sessionExpired"));
        return false;
      }
      // 作用域切换失败后 Host 已关闭服务，不能留在选企页重试；单归属也无从改选。
      const scopeFailed = CommandError.is(e) && e.code === ERROR_CODE.AUTH_SCOPE_SWITCH_FAILED;
      if (scopeFailed || pending.companies.length === 1) {
        await expirePendingToCredentials(message);
        return false;
      }
      set({
        loginStage: "company_selection",
        selectingCompanyUserUuid: null,
        error: message,
      });
      return false;
    }
  }

  return {
    clearPendingLogin,
    currentAttempt,
    clearStoredSession,
    clearActiveIdentity,
    rejectAgentAdmission: (companyName?: string) =>
      failClosedAfterScopeMutation(agentAccessDeniedMessage(companyName)),
    persistCompanySession,
    persistPersonalSession,
    selectPendingCompany,
    probeRestoredSession,
    nextAttempt: () => ++loginAttempt,
    invalidateAttempts: () => {
      loginAttempt += 1;
    },
    isAttemptCurrent: (attempt: number) => attempt === loginAttempt,
    getPendingLogin: () => pendingLogin,
    setPendingLogin: (value: PendingLoginSession | null) => {
      pendingLogin = value;
    },
  };
}

export type AuthStoreContext = ReturnType<typeof createAuthStoreContext>;
