import { authManager } from "../api/auth";
import { opSwitchCompany, UserBackendError } from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import {
  loadSession,
  migrateLegacyToKeyring,
  canRestoreStoredSession,
  clearLegacyLocalStorage,
  clearSession,
  clearSessionInvalidated,
  isSessionInvalidated,
} from "./authPersistence";
import { backendIdentityFromJwt, canonicalUserUuidFromJwt } from "./authIdentity";
import { loadSelectedCompany } from "./selectedCompany";
import { pickRestoredCompany } from "./authRestoreCompanyFallback";
import { resetUserStores } from "./resetUserStores";
import { PASSWORD_CHANGE_MODE, selectableCompanies } from "./authLogin";
import { PROBE_PASSWORD_CHANGE_REQUIRED } from "./authSessionProbe";
import { CREDENTIALS_IDLE, sessionEndMessage } from "./authStoreSupport";
import type { AuthGet, AuthSet } from "./authStoreTypes";
import { AgentAccessDeniedError, type AuthStoreContext } from "./authStoreContext";
import { ADOPT_PASSWORD_CHANGE_REQUIRED, adoptHostSession } from "./authAdoptHostSession";
import { restoreKeyringNotice } from "./authKeyringError";
import { tAuth } from "../i18n/t";
import {
  AUTH_RESTORE_FAILED_LOG_KEY,
  AUTH_RESTORE_STAGE,
  restoreFailureFields,
  type AuthRestoreStage,
} from "./authRestoreLog";

export function createRestoreSessionAction(set: AuthSet, _get: AuthGet, ctx: AuthStoreContext) {
  /** 宿主持有的会话仍要求改密（Q-91）：会话不动，进宿主模式的改密页。 */
  const enterHostPasswordChange = () =>
    set({
      ...CREDENTIALS_IDLE,
      error: "",
      passwordChangeMode: PASSWORD_CHANGE_MODE.HOST_SESSION,
      passwordChangeError: "",
      passwordChangeSubmitting: false,
    });

  return async () => {
    // 失败时只记到了哪一步（0003 脱敏日志），不影响流程。
    let stage: AuthRestoreStage = AUTH_RESTORE_STAGE.INVALIDATED;
    try {
      let token: string | null = null;
      let refreshToken: string | null = null;
      let refreshExpiresAt: string | null = null;
      let username = "";

      if (isSessionInvalidated()) {
        try {
          await clearSession();
          clearSessionInvalidated();
        } catch {
          /* keep invalidation sentinel */
        }
        clearLegacyLocalStorage();
        return false;
      }

      stage = AUTH_RESTORE_STAGE.ADOPT_HOST;
      const adopted = await adoptHostSession(ctx);
      if (adopted === ADOPT_PASSWORD_CHANGE_REQUIRED) {
        enterHostPasswordChange();
        return false;
      }
      if (adopted !== null) return adopted;

      stage = AUTH_RESTORE_STAGE.LOAD_SESSION;
      const session = await loadSession();
      if (session && canRestoreStoredSession(session)) {
        token = session.accessToken;
        refreshToken = session.refreshToken ?? null;
        refreshExpiresAt = session.refreshExpiresAt ?? null;
        username = session.username ?? "";
      } else if (session) {
        await ctx.clearStoredSession();
      }

      if (!token) {
        stage = AUTH_RESTORE_STAGE.MIGRATE_LEGACY;
        const migrated = await migrateLegacyToKeyring();
        if (migrated && canRestoreStoredSession(migrated)) {
          token = migrated.accessToken;
          refreshToken = migrated.refreshToken ?? null;
          refreshExpiresAt = migrated.refreshExpiresAt ?? null;
          username = migrated.username ?? "";
        }
      }

      if (!token) {
        clearLegacyLocalStorage();
        return false;
      }

      stage = AUTH_RESTORE_STAGE.IDENTITY;
      const fromJwt = backendIdentityFromJwt(token);
      const remembered = loadSelectedCompany();
      const userUuid =
        canonicalUserUuidFromJwt(token) || remembered?.userUuid || fromJwt?.userId || "";
      if (!userUuid) {
        await ctx.clearStoredSession();
        set({
          isAuthenticated: false,
          username: "",
          error: tAuth("error.identityMissingRelogin"),
        });
        return false;
      }
      stage = AUTH_RESTORE_STAGE.DEVICE_ID;
      let deviceId = "";
      try {
        deviceId = await invokeCmd(CMD.AUTH_GET_DEVICE_ID);
        authManager.setDeviceId(deviceId);
      } catch {
        /* device_id optional */
      }

      stage = AUTH_RESTORE_STAGE.PROBE;
      const probe = await ctx.probeRestoredSession(token, refreshToken, deviceId);
      if (probe.kind === "transient") {
        logger.warn("[auth] restored session probe inconclusive");
        set({
          isAuthenticated: false,
          username,
          pendingUsername: username,
          error: probe.message,
        });
        return false;
      }
      if (probe.kind === PROBE_PASSWORD_CHANGE_REQUIRED) {
        // 强制改密：pending 只留内存；探测时已轮转 RT 的话 keyring 那份已作废，先清掉。
        if (probe.rotated) await ctx.clearStoredSession();
        ctx.setPendingLogin({
          attempt: ctx.nextAttempt(),
          accessToken: probe.accessToken,
          refreshToken: probe.refreshToken ?? "",
          refreshExpiresAt,
          userUuid,
          username,
          companies: [],
          restored: !probe.rotated,
        });
        set({
          isAuthenticated: false,
          username,
          pendingUsername: username,
          ...CREDENTIALS_IDLE,
          error: "",
          passwordChangeMode: PASSWORD_CHANGE_MODE.PENDING_LOGIN,
          passwordChangeError: "",
          passwordChangeSubmitting: false,
        });
        return false;
      }
      if (probe.kind === "invalid") {
        const cleared = await ctx.clearStoredSession();
        const identityCleared = await ctx.clearActiveIdentity();
        await resetUserStores();
        set({
          isAuthenticated: false,
          username: "",
          companies: [],
          activeCompany: null,
          principalKind: null,
          pendingUsername: "",
          ...CREDENTIALS_IDLE,
          logoutFailure: cleared && identityCleared ? null : tAuth("logout.cleanupFailed"),
          error: sessionEndMessage(probe.reason, cleared),
        });
        return false;
      }

      stage = AUTH_RESTORE_STAGE.PICK_COMPANY;
      token = probe.accessToken;
      refreshToken = probe.refreshToken;
      const listed = selectableCompanies(probe.companies);
      // 一家企业都没有：恢复成个人会话（Q-305），移交方式同下面的企业恢复。
      if (!listed.length) {
        stage = AUTH_RESTORE_STAGE.PERSIST;
        const handoff = { refreshToken: refreshToken ?? "", refreshExpiresAt };
        return await ctx.persistPersonalSession({ userUuid, userAccess: token, handoff, username });
      }
      // 记住的企业读不到时用宿主当前身份兜底；进选企业页前的脱敏日志也在里面打。
      const picked = await pickRestoredCompany(userUuid, remembered, listed);

      if (!picked && listed.length > 1) {
        const sessionCleared = await ctx.clearStoredSession();
        const identityCleared = sessionCleared ? await ctx.clearActiveIdentity() : false;
        if (!sessionCleared || !identityCleared) {
          set({
            logoutPending: false,
            logoutFailure: tAuth("logout.cleanupFailed"),
          });
          return false;
        }
        const attempt = ctx.nextAttempt();
        ctx.setPendingLogin({
          attempt,
          accessToken: token,
          refreshToken: refreshToken ?? "",
          refreshExpiresAt,
          userUuid,
          username,
          companies: listed,
        });
        await resetUserStores();
        set({
          isAuthenticated: false,
          username,
          pendingUsername: username,
          loginCandidates: listed,
          loginStage: "company_selection",
          selectingCompanyUserUuid: null,
          loading: false,
          error: "",
          companies: [],
          activeCompany: null,
          principalKind: null,
        });
        return false;
      }

      if (!picked) {
        const cleared = await ctx.clearStoredSession();
        const identityCleared = await ctx.clearActiveIdentity();
        await resetUserStores();
        set({
          isAuthenticated: false,
          username: "",
          companies: [],
          activeCompany: null,
          principalKind: null,
          pendingUsername: "",
          ...CREDENTIALS_IDLE,
          logoutFailure: cleared && identityCleared ? null : tAuth("logout.cleanupFailed"),
          error: cleared ? tAuth("error.noCompany") : tAuth("error.sessionExpiredKeyringFailed"),
        });
        return false;
      }

      stage = AUTH_RESTORE_STAGE.SWITCH_COMPANY;
      const switched = await opSwitchCompany(
        {
          companyUserUuid: picked.companyUserUuid,
          companyUuid: picked.companyUuid,
        },
        { baseUrl: apiClient.baseUrl, token, deviceId },
      );
      if (switched.company.companyUserUuid !== picked.companyUserUuid) {
        throw new Error("company_user_uuid mismatch");
      }
      stage = AUTH_RESTORE_STAGE.PERSIST;
      return await ctx.persistCompanySession({
        userUuid,
        userAccess: token,
        // 恢复路径读的是 keyring 里的 RT。它可能已被上一次运行的宿主轮转过，所以移交后
        // 立刻由宿主接管轮转，前端这份到此为止不再使用。
        handoff: {
          refreshToken: refreshToken ?? "",
          refreshExpiresAt,
        },
        username,
        company: switched.company,
        enterpriseToken: switched.accessToken,
        companies: listed,
      });
    } catch (error) {
      logger.warn(AUTH_RESTORE_FAILED_LOG_KEY, restoreFailureFields(stage, error));
      // 接管宿主会话时列企业撞上 4223（宿主标志尚未置上）：同样进宿主模式改密页。
      const hostPasswordChange =
        stage === AUTH_RESTORE_STAGE.ADOPT_HOST &&
        error instanceof UserBackendError &&
        error.isPasswordChangeRequired;
      if (hostPasswordChange) {
        enterHostPasswordChange();
        return false;
      }
      if (error instanceof AgentAccessDeniedError) {
        await ctx.rejectAgentAdmission(error.companyName);
        return false;
      }
      authManager.detachSession();
      await resetUserStores();
      // 钥匙串没有或锁着：启动时不弹解锁框，退回登录页并说清楚为什么（只对登录过的机器说）。
      const keyringMessage = restoreKeyringNotice(error);
      if (keyringMessage) set({ isAuthenticated: false, error: keyringMessage });
      return false;
    }
  };
}
