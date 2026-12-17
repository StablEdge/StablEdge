import { authManager } from "../api/auth";
import { opLogin, opLogout, UserBackendError } from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import { keyringErrorMessage, prepareKeyringForLogin } from "./authKeyringError";
import {
  PASSWORD_CHANGE_MODE,
  selectableCompanies,
  type PendingLoginSession,
  type SubmitCredentialsResult,
} from "./authLogin";
import { loginLockedUntilOf } from "./authRateLimit";
import { CREDENTIALS_IDLE, loginErrorMessage, realNameGateBeforeSwitch } from "./authStoreSupport";
import type { AuthGet, AuthSet } from "./authStoreTypes";
import type { AuthStoreContext } from "./authStoreContext";
import { tAuth } from "../i18n/t";
import { saveHistory } from "./authPersistence";

export function createCredentialActions(set: AuthSet, get: AuthGet, ctx: AuthStoreContext) {
  /** 个人会话提交；作用域改动失败时 `persistPersonalSession` 已收尾并写好错误。 */
  const loginAsPersonal = async (
    attempt: number,
    session: Omit<PendingLoginSession, "attempt" | "companies">,
  ): Promise<SubmitCredentialsResult> => {
    saveHistory(session.username);
    try {
      const persisted = await ctx.persistPersonalSession({
        userUuid: session.userUuid,
        userAccess: session.accessToken,
        handoff: {
          refreshToken: session.refreshToken,
          refreshExpiresAt: session.refreshExpiresAt,
        },
        username: session.username,
        realName: session.realName,
      });
      if (!ctx.isAttemptCurrent(attempt)) return "failed";
      if (persisted) return "authenticated";
      set({ loading: false, error: tAuth("error.identityMissingBlocked") });
    } catch (e) {
      logger.warn("[auth] persist personal session failed", e);
    }
    return "failed";
  };

  const submitCredentials: ReturnType<AuthGet>["submitCredentials"] = async (
    username,
    password,
    refreshTtlDays,
  ) => {
    if (get().loading || get().logoutPending) return "failed";
    // 登录锁定（4222）期间密码正确也会被拒：倒计时走完前不发请求。
    const lockedUntil = get().loginLockedUntil;
    if (lockedUntil !== null && lockedUntil > Date.now()) return "failed";
    const attempt = ctx.nextAttempt();
    ctx.clearPendingLogin();
    set({
      error: "",
      notice: "",
      loginLockedUntil: null,
      pendingUsername: username,
      ...CREDENTIALS_IDLE,
      loading: true,
    });
    try {
      // 钥匙串存不了会话就不让登录：发出账号密码之前停下（锁着时这里会请系统弹解锁框），
      // 错误由下面的 catch 显示。
      await prepareKeyringForLogin();
      let deviceId = "";
      try {
        deviceId = await invokeCmd(CMD.AUTH_GET_DEVICE_ID);
        authManager.setDeviceId(deviceId);
      } catch {
        /* device_id optional */
      }

      const result = await opLogin(
        {
          username,
          password,
          refreshTtlDays,
          deviceId: deviceId || undefined,
          deviceName: "StablEdge Desktop",
        },
        { baseUrl: apiClient.baseUrl, deviceId },
      );
      if (!ctx.isAttemptCurrent(attempt)) return "failed";

      const refreshExpiresAt =
        result.refreshExpiresAt ||
        (result.refreshExpiresIn > 0
          ? new Date(Date.now() + result.refreshExpiresIn * 1000).toISOString()
          : null);
      const session = {
        attempt,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        refreshExpiresAt,
        userUuid: result.userUuid,
        username: result.username || username,
        // 登录应答本来就带 user：没有真名就是空串，不再补拉（之后改名由焦点刷新跟上）。
        realName: result.realName ?? "",
      };
      if (result.mustChangePassword) {
        // 强制改密（Q-91）：pending token 只留内存，不列企业、不选企，先进改密页。
        ctx.setPendingLogin({ ...session, companies: [] });
        set({
          loading: false,
          error: "",
          pendingUsername: session.username,
          passwordChangeMode: PASSWORD_CHANGE_MODE.PENDING_LOGIN,
          passwordChangeError: "",
          passwordChangeSubmitting: false,
        });
        return "password_change_required";
      }
      // 实名分支点（Q-91 留位）：目前恒为 PROCEED，引导方案定稿后在这里分流。
      realNameGateBeforeSwitch(result.realPersonVerified);
      const candidates = selectableCompanies(result.companies);
      // 一家企业都没有（含全部停用、已离职，Q-307 甲）：以个人身份登录（Q-305）。
      if (!candidates.length) return await loginAsPersonal(attempt, session);

      ctx.setPendingLogin({ ...session, companies: candidates });

      if (candidates.length === 1) {
        const ok = await ctx.selectPendingCompany(candidates[0].companyUserUuid, true);
        return ok ? "authenticated" : "failed";
      }

      set({
        loading: false,
        error: "",
        loginStage: "company_selection",
        pendingUsername: result.username || username,
        loginCandidates: candidates,
        selectingCompanyUserUuid: null,
      });
      return "selection_required";
    } catch (e: unknown) {
      if (!ctx.isAttemptCurrent(attempt)) return "failed";
      ctx.clearPendingLogin();
      const keyringMessage = keyringErrorMessage(e);
      if (keyringMessage) {
        set({ loading: false, error: keyringMessage });
        return "failed";
      }
      if (e instanceof UserBackendError && e.isLoginLocked) {
        // 锁定不是「密码错误」：只显示倒计时（LoginAlerts），按钮禁用到解锁。
        set({ loading: false, error: "", loginLockedUntil: loginLockedUntilOf(e) });
        return "failed";
      }
      set({ loading: false, error: loginErrorMessage(e) });
      return "failed";
    }
  };

  const login: ReturnType<AuthGet>["login"] = async (username, password, refreshTtlDays) => {
    const result = await get().submitCredentials(username, password, refreshTtlDays);
    return result === "authenticated";
  };

  const selectLoginCompany: ReturnType<AuthGet>["selectLoginCompany"] = async (companyUserUuid) => {
    return ctx.selectPendingCompany(companyUserUuid);
  };

  const cancelPendingLogin: ReturnType<AuthGet>["cancelPendingLogin"] = async () => {
    const pending = ctx.getPendingLogin();
    ctx.invalidateAttempts();
    ctx.clearPendingLogin();
    set({
      isAuthenticated: false,
      error: "",
      pendingUsername: pending?.username || get().pendingUsername,
      ...CREDENTIALS_IDLE,
    });
    if (pending) {
      void opLogout(
        { refreshToken: pending.refreshToken },
        { baseUrl: apiClient.baseUrl, token: pending.accessToken, userUuid: pending.userUuid },
      ).catch(() => {
        logger.warn("[auth] pending login logout failed");
      });
    }
  };
  const clearLoginLock: ReturnType<AuthGet>["clearLoginLock"] = () => {
    set({ loginLockedUntil: null });
  };
  const noteInviteJoined: ReturnType<AuthGet>["noteInviteJoined"] = () => {
    // 退出没成功（仍在主界面）时不改登录页提示。
    if (get().isAuthenticated) return;
    set({ error: "", notice: tAuth("inviteJoin.joined") });
  };
  return {
    submitCredentials,
    login,
    selectLoginCompany,
    cancelPendingLogin,
    clearLoginLock,
    noteInviteJoined,
  };
}
