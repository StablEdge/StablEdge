/**
 * 强制改密页（Q-91，4223）的 store 动作与检测处理。
 *
 * 两种模式（`PASSWORD_CHANGE_MODE`）：
 * - `PENDING_LOGIN`：登录 / keyring 恢复阶段，流程见 `authPasswordChangePending.ts`；
 * - `HOST_SESSION`：宿主已持有会话（运行期 403、宿主事件、接管别的窗口装的会话）。改密用宿主给的
 *   user-first token；成功后调 `credential_session_refresh`，**只认**返回视图的 `mustChangePassword`
 *   （前端不能自己宣布已改密）；宿主报 NotAuthenticated 时按登出处理。
 *
 * 检测入口（`api/auth/passwordChangeRequired.ts` 上报）：前端请求 403 + 4223、宿主事件
 * `auth_password_change_required` 直接进改密页；宿主 / Sidecar 错误码先请宿主 refresh 重判再进。
 * 宿主事件 `auth_password_change_cleared` 退出宿主模式。
 */
import { authManager } from "../api/auth";
import {
  ensureHostToken,
  refreshHostSession,
  revokeHostSession,
} from "../api/auth/hostCredentials";
import { PASSWORD_CHANGED_SOURCE, SESSION_END_REASON } from "../api/auth/passwordChanged";
import {
  PASSWORD_CHANGE_REQUIRED_SOURCE,
  type PasswordChangeRequiredSource,
} from "../api/auth/passwordChangeRequired";
import { opChangePassword } from "../api/auth/userBackend";
import { apiClient } from "../api/client";
import { TEAM_AUTH } from "../flavor/teamAuth";
import { tAuth } from "../i18n/t";
import { CommandError } from "../platform/invoke";
import { logger } from "../platform/log";
import { PASSWORD_CHANGE_MODE } from "./authLogin";
import { createPendingPasswordChange, PASSWORD_CHANGE_IDLE } from "./authPasswordChangePending";
import { changePasswordErrorMessage, PASSWORD_CHANGE_TEXT_KEY } from "./authPasswordChangeSupport";
import { CREDENTIALS_IDLE } from "./authStoreSupport";
import type { AuthGet, AuthSet, AuthState } from "./authStoreTypes";
import type { AuthStoreContext } from "./authStoreContext";

/** 改密后当前会话未保留、宿主会话随之撤销时写进宿主日志的原因。 */
export const PASSWORD_CHANGED_REVOKE_REASON = "password changed, current session not kept";
/** 不通知服务端：服务端已撤销这条会话，再拿它登出只会失败。 */
const PASSWORD_CHANGED_NOTIFY_SERVER = false;

function isHostSessionGone(error: unknown): boolean {
  return CommandError.is(error) && TEAM_AUTH.isCredentialNotAuthenticated(error);
}

type PasswordChangeActions = Pick<AuthState, "submitPasswordChange" | "leavePasswordChange">;

export function createPasswordChangeActions(set: AuthSet, get: AuthGet, ctx: AuthStoreContext) {
  const pendingFlow = createPendingPasswordChange(set, get, ctx);
  /** 宿主模式下改密已生效、只差确认：再次提交只重做 refresh，不再拿旧密码改一次。 */
  let hostChangeApplied = false;
  /** 错误码命中后的重判 refresh：同一时间只飞一个，结束后才允许下一次（多条流 / 请求同时命中）。 */
  let recheckInFlight: Promise<void> | null = null;

  function enterHostMode(): void {
    if (get().passwordChangeMode !== null) return;
    hostChangeApplied = false;
    set({
      passwordChangeMode: PASSWORD_CHANGE_MODE.HOST_SESSION,
      passwordChangeError: "",
      passwordChangeSubmitting: false,
    });
  }

  async function exitHostMode(): Promise<boolean> {
    hostChangeApplied = false;
    set({ ...PASSWORD_CHANGE_IDLE });
    // 未登录（接管别的窗口装的会话）：标志已清，重走恢复，由 adopt 接管宿主会话。
    if (!get().isAuthenticated) await get().tryRestoreSession();
    return true;
  }

  /** 宿主会话已不在（`hostGone`）或改密后当前会话未保留：按登出处理。 */
  async function endHostSession(hostGone: boolean): Promise<void> {
    hostChangeApplied = false;
    set({ ...PASSWORD_CHANGE_IDLE });
    if (get().isAuthenticated) {
      if (hostGone) authManager.expireSession(SESSION_END_REASON.PASSWORD_CHANGED);
      else TEAM_AUTH.takeOverPasswordChanged(PASSWORD_CHANGED_SOURCE.HTTP);
      return;
    }
    if (!hostGone) {
      try {
        await revokeHostSession(PASSWORD_CHANGED_REVOKE_REASON, PASSWORD_CHANGED_NOTIFY_SERVER);
      } catch (e) {
        logger.warn("[auth] revoke host session after password change failed", e);
      }
    }
    await ctx.clearStoredSession();
    set({ ...CREDENTIALS_IDLE, error: "", notice: tAuth(PASSWORD_CHANGE_TEXT_KEY.NOTICE_RELOGIN) });
  }

  async function confirmHost(): Promise<boolean> {
    let mustChangePassword: boolean;
    try {
      ({ mustChangePassword } = await refreshHostSession());
    } catch (e) {
      if (isHostSessionGone(e)) {
        await endHostSession(true);
        return false;
      }
      logger.warn("[auth] host refresh after password change failed", e);
      set({
        passwordChangeSubmitting: false,
        passwordChangeError: tAuth(PASSWORD_CHANGE_TEXT_KEY.CONFIRM_FAILED),
      });
      return false;
    }
    if (get().passwordChangeMode !== PASSWORD_CHANGE_MODE.HOST_SESSION) return false;
    if (mustChangePassword) {
      // 服务端仍要求改密：下次提交重新改一次（不是只重做确认）。
      hostChangeApplied = false;
      set({
        passwordChangeSubmitting: false,
        passwordChangeError: tAuth(PASSWORD_CHANGE_TEXT_KEY.STILL_REQUIRED),
      });
      return false;
    }
    return await exitHostMode();
  }

  async function submitHost(oldPassword: string, newPassword: string): Promise<boolean> {
    if (!hostChangeApplied) {
      let data: unknown;
      try {
        const { token } = await ensureHostToken({ userFirst: true });
        ({ data } = await opChangePassword(
          { oldPassword, newPassword },
          { baseUrl: apiClient.baseUrl, token, deviceId: authManager.deviceId },
        ));
      } catch (e) {
        if (isHostSessionGone(e)) {
          await endHostSession(true);
          return false;
        }
        set({
          passwordChangeSubmitting: false,
          passwordChangeError: changePasswordErrorMessage(e),
        });
        return false;
      }
      if (!TEAM_AUTH.parseChangePasswordResult(data).currentSessionKept) {
        await endHostSession(false);
        return false;
      }
      hostChangeApplied = true;
    }
    return await confirmHost();
  }

  const submitPasswordChange: AuthState["submitPasswordChange"] = async (
    oldPassword,
    newPassword,
  ) => {
    const mode = get().passwordChangeMode;
    if (mode === null || get().passwordChangeSubmitting) return false;
    if (!oldPassword || !newPassword) {
      set({ passwordChangeError: tAuth(PASSWORD_CHANGE_TEXT_KEY.FIELDS_REQUIRED) });
      return false;
    }
    set({ passwordChangeSubmitting: true, passwordChangeError: "" });
    return mode === PASSWORD_CHANGE_MODE.PENDING_LOGIN
      ? await pendingFlow.submitPending(oldPassword, newPassword)
      : await submitHost(oldPassword, newPassword);
  };

  const leavePasswordChange: AuthState["leavePasswordChange"] = async () => {
    const mode = get().passwordChangeMode;
    if (mode === PASSWORD_CHANGE_MODE.PENDING_LOGIN) {
      await pendingFlow.leavePending();
      return;
    }
    if (mode !== PASSWORD_CHANGE_MODE.HOST_SESSION) return;
    hostChangeApplied = false;
    // 先登出再退出改密模式：否则登出完成前主界面会闪现。
    await get().logout();
    if (get().isAuthenticated) {
      set({ passwordChangeError: get().logoutFailure ?? tAuth(PASSWORD_CHANGE_TEXT_KEY.FAILED) });
      return;
    }
    set({ ...PASSWORD_CHANGE_IDLE });
  };

  /** `onPasswordChangeRequiredDetected` 的处理方：只在已登录且未处于改密页时接管。 */
  function handleRequired(source: PasswordChangeRequiredSource): void {
    const state = get();
    if (!state.isAuthenticated || state.logoutPending || state.passwordChangeMode !== null) return;
    if (source !== PASSWORD_CHANGE_REQUIRED_SOURCE.ERROR_CODE) {
      enterHostMode();
      return;
    }
    if (recheckInFlight !== null) return;
    // Sidecar 直连 DAB 收到 403 时宿主不知道：先请宿主 refresh 重判标志。
    recheckInFlight = (async () => {
      let required = true;
      try {
        required = (await refreshHostSession()).mustChangePassword !== false;
      } catch (e) {
        if (isHostSessionGone(e)) return;
        logger.warn("[auth] host refresh after password-change error code failed", e);
      }
      if (required && get().isAuthenticated) enterHostMode();
    })().finally(() => {
      recheckInFlight = null;
    });
  }

  /** `onPasswordChangeCleared` 的处理方：宿主标志已清，退出宿主模式（提交中由提交流程收尾）。 */
  function handleCleared(): void {
    const state = get();
    if (state.passwordChangeMode !== PASSWORD_CHANGE_MODE.HOST_SESSION) return;
    if (state.passwordChangeSubmitting) return;
    void exitHostMode();
  }

  const actions: PasswordChangeActions = { submitPasswordChange, leavePasswordChange };
  return { actions, handleRequired, handleCleared };
}
