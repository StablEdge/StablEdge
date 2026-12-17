/**
 * 登录阶段的强制改密（Q-91，`PASSWORD_CHANGE_MODE.PENDING_LOGIN`）。
 *
 * pending token 只在 `authStoreContext` 的内存里（不写任何存储、不打日志），宿主还不知道它；
 * 中途退出、关窗、登出都会丢弃。改密成功后的判定顺序：
 * 1. `op=change_password` 响应带 `must_change_password` 就以它为准；带新 token 就换用新 token；
 * 2. 响应没给标志时，用最新的 pending refresh 调 `op=refresh`，此后选企一律用轮转后的 token；
 *    refresh 返回 401 / 4221 是改密生效的正常结果：清 pending，回登录页显示提示（不是错误），不重试；
 * 3. 标志仍为真 → 停在改密页；否则列企业 → 选企 → 移交宿主（`install` 时不带强制改密标志）。
 */
import { authManager } from "../api/auth";
import {
  opChangePassword,
  opCompanies,
  opLogout,
  opRefresh,
  type ChangePasswordResponse,
  type CompanyContext,
} from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import { TEAM_AUTH } from "../flavor/teamAuth";
import { tAuth } from "../i18n/t";
import { logger } from "../platform/log";
import { selectableCompanies, type PendingLoginSession } from "./authLogin";
import {
  changePasswordErrorMessage,
  isOldPasswordWrong,
  isRevokedAfterPasswordChange,
  PASSWORD_CHANGE_TEXT_KEY,
} from "./authPasswordChangeSupport";
import { CREDENTIALS_IDLE, isPendingExpired, loginErrorMessage } from "./authStoreSupport";
import type { AuthGet, AuthSet } from "./authStoreTypes";
import type { AuthStoreContext } from "./authStoreContext";

/** 退出改密页时一并复位的页面状态。 */
export const PASSWORD_CHANGE_IDLE = {
  passwordChangeMode: null,
  passwordChangeError: "",
  passwordChangeSubmitting: false,
} as const;

/** 回登录页时的提示：`notice` 用提示样式，`error` 用错误样式，二者只给一个。 */
type LoginPageMessage = { notice: string } | { error: string };

export function createPendingPasswordChange(set: AuthSet, get: AuthGet, ctx: AuthStoreContext) {
  // pending 会话还没移交宿主：显式带 userUuid，宿主才能定位改密后要换存的受信设备凭证（Q-104）。
  const userCtx = (token: string, userUuid?: string) => ({
    baseUrl: apiClient.baseUrl,
    token,
    deviceId: authManager.deviceId,
    userUuid,
  });

  /** 丢弃 pending 会话回登录页；来自 keyring 恢复时一并清 keyring。 */
  async function dropPending(pending: PendingLoginSession, message: LoginPageMessage) {
    ctx.invalidateAttempts();
    ctx.clearPendingLogin();
    set({
      ...PASSWORD_CHANGE_IDLE,
      isAuthenticated: false,
      pendingUsername: pending.username,
      ...CREDENTIALS_IDLE,
      notice: "",
      error: "",
      ...message,
    });
    if (pending.restored) await ctx.clearStoredSession();
  }

  /** 一家企业都没有：以个人身份提交（Q-305）；失败时 `persistPersonalSession` 已收尾。 */
  async function continuePersonal(next: PendingLoginSession): Promise<boolean> {
    try {
      const persisted = await ctx.persistPersonalSession({
        userUuid: next.userUuid,
        userAccess: next.accessToken,
        handoff: { refreshToken: next.refreshToken, refreshExpiresAt: next.refreshExpiresAt },
        username: next.username,
        realName: next.realName,
      });
      if (persisted) {
        ctx.clearPendingLogin();
        return true;
      }
      await dropPending(next, { error: tAuth("error.identityMissingBlocked") });
    } catch (e) {
      logger.warn("[auth] persist personal session after password change failed", e);
    }
    return false;
  }

  /** 标志已清：列企业 → 一家都没有走个人，单归属直接选企，多归属进选择页。 */
  async function continueLogin(next: PendingLoginSession): Promise<boolean> {
    set({ ...PASSWORD_CHANGE_IDLE, loading: true, error: "" });
    let companies: CompanyContext[];
    try {
      companies = selectableCompanies(await opCompanies(userCtx(next.accessToken)));
    } catch (e) {
      if (ctx.getPendingLogin() !== next) return false;
      await dropPending(next, { error: loginErrorMessage(e) });
      return false;
    }
    if (ctx.getPendingLogin() !== next) return false;
    if (!companies.length) return await continuePersonal(next);
    ctx.setPendingLogin({ ...next, companies });
    if (companies.length === 1) {
      return await ctx.selectPendingCompany(companies[0].companyUserUuid, true);
    }
    set({
      loading: false,
      error: "",
      loginStage: "company_selection",
      pendingUsername: next.username,
      loginCandidates: companies,
      selectingCompanyUserUuid: null,
    });
    return true;
  }

  /** 改密已生效后的重判；返回 `null` 表示流程已结束（回登录页或已过期）。 */
  async function confirmAfterChange(
    pending: PendingLoginSession,
    response: ChangePasswordResponse,
  ): Promise<{ next: PendingLoginSession; required: boolean } | null> {
    let next = pending;
    if (response.tokens) {
      next = {
        ...next,
        accessToken: response.tokens.accessToken,
        refreshToken: response.tokens.refreshToken,
        refreshExpiresAt: response.tokens.refreshExpiresAt || next.refreshExpiresAt,
      };
    }
    if (response.mustChangePassword !== null) {
      return { next, required: response.mustChangePassword };
    }
    try {
      const refreshed = await opRefresh(next.refreshToken, {
        baseUrl: apiClient.baseUrl,
        deviceId: authManager.deviceId,
      });
      if (ctx.getPendingLogin() !== pending) return null;
      next = {
        ...next,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        refreshExpiresAt: refreshed.refreshExpiresAt || next.refreshExpiresAt,
      };
      // 旧服务端不下发标志（`null`）时没有改密门禁，按已清处理。
      return { next, required: refreshed.mustChangePassword === true };
    } catch (e) {
      if (ctx.getPendingLogin() !== pending) return null;
      const revoked = isRevokedAfterPasswordChange(e);
      if (!revoked) logger.warn("[auth] refresh after password change failed", e);
      await dropPending(
        pending,
        revoked
          ? { notice: tAuth(PASSWORD_CHANGE_TEXT_KEY.NOTICE_RELOGIN) }
          : { error: tAuth(PASSWORD_CHANGE_TEXT_KEY.CONFIRM_FAILED) },
      );
      return null;
    }
  }

  async function submitPending(oldPassword: string, newPassword: string): Promise<boolean> {
    const pending = ctx.getPendingLogin();
    if (!pending) {
      set({ ...PASSWORD_CHANGE_IDLE, ...CREDENTIALS_IDLE });
      return false;
    }
    let response: ChangePasswordResponse;
    try {
      response = await opChangePassword(
        { oldPassword, newPassword },
        userCtx(pending.accessToken, pending.userUuid),
      );
    } catch (e) {
      if (ctx.getPendingLogin() !== pending) return false;
      // 旧密码错（4201）也是 HTTP 401：先于「401 即过期」分流，留在改密页、不丢 pending。
      if (!isOldPasswordWrong(e) && isPendingExpired(e)) {
        await dropPending(pending, { error: tAuth("error.sessionExpired") });
        return false;
      }
      set({ passwordChangeSubmitting: false, passwordChangeError: changePasswordErrorMessage(e) });
      return false;
    }
    if (ctx.getPendingLogin() !== pending) return false;
    if (!TEAM_AUTH.parseChangePasswordResult(response.data).currentSessionKept) {
      await dropPending(pending, { notice: tAuth(PASSWORD_CHANGE_TEXT_KEY.NOTICE_RELOGIN) });
      return false;
    }
    const confirmed = await confirmAfterChange(pending, response);
    if (!confirmed) return false;
    ctx.setPendingLogin(confirmed.next);
    if (confirmed.required) {
      set({
        passwordChangeSubmitting: false,
        passwordChangeError: tAuth(PASSWORD_CHANGE_TEXT_KEY.STILL_REQUIRED),
      });
      return false;
    }
    return await continueLogin(confirmed.next);
  }

  /** 放弃改密：丢 pending，尽力注销这对临时 token（宿主不知道它们，只能前端撤）。 */
  async function leavePending(): Promise<void> {
    const pending = ctx.getPendingLogin();
    ctx.invalidateAttempts();
    ctx.clearPendingLogin();
    set({
      ...PASSWORD_CHANGE_IDLE,
      isAuthenticated: false,
      error: "",
      notice: "",
      pendingUsername: pending?.username || get().pendingUsername,
      ...CREDENTIALS_IDLE,
    });
    if (!pending) return;
    if (pending.restored) await ctx.clearStoredSession();
    void opLogout(
      { refreshToken: pending.refreshToken },
      { baseUrl: apiClient.baseUrl, token: pending.accessToken, userUuid: pending.userUuid },
    ).catch(() => {
      logger.warn("[auth] pending password change logout failed");
    });
  }

  return { submitPending, leavePending };
}
