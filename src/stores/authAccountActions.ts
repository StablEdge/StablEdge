import { authManager } from "../api/auth";
import { revokeHostSession } from "../api/auth/hostCredentials";
import { ERROR_CODE } from "../platform/errorCodes";
import { CMD } from "../platform/commands";
import { CommandError, invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import { setMainWindowSizingSuspended } from "../platform/windowSize";
import { resetUserStores } from "./resetUserStores";
import { CREDENTIALS_IDLE, EMPTY_PROFILE } from "./authStoreSupport";
import { forgetSelfNames } from "./authSelfNames";
import type { AuthGet, AuthSet } from "./authStoreTypes";
import { AgentAccessDeniedError, type AuthStoreContext } from "./authStoreContext";
import { tAuth } from "../i18n/t";
import { STAGE, switchCompanyFailedMessage } from "./companyEstablishmentFailure";

/**
 * 退出链第一步：停宿主统一同步（含推送通道）。失败只记日志，不阻断退出。
 * 注意：同步一旦停掉，后续清理失败也不会自动恢复；令牌在这之前已经丢弃，只能再点一次退出。
 */
async function stopHostSync(): Promise<void> {
  try {
    await invokeCmd(CMD.SYNC_DEACTIVATE);
  } catch (e) {
    logger.warn("[auth] sync deactivate before revoke failed", e);
  }
}

export function createAccountActions(set: AuthSet, get: AuthGet, ctx: AuthStoreContext) {
  const fetchProfile: ReturnType<AuthGet>["fetchProfile"] = async () => {
    const company = authManager.getActiveCompany();
    if (company) set({ activeCompany: company, companies: authManager.getCompanies() });
  };

  const switchCompany: ReturnType<AuthGet>["switchCompany"] = async (companyUserUuid) => {
    try {
      const userUuid = authManager.getUserUuid();
      if (!userUuid) return false;
      // 切企业交给宿主：它持有 refresh token，因此 user token 恰好在此刻过期也能完成
      // 交换；同时它会取消旧企业上下文下所有在跑的流，避免一次对话的后半段被记到另
      // 一家公司名下。
      const company = await authManager.switchCompany(companyUserUuid);
      const enterpriseToken = authManager.getEnterpriseToken();
      if (!enterpriseToken) return false;
      return await ctx.persistCompanySession({
        userUuid,
        userAccess: authManager.getUserAccessToken() ?? "",
        handoff: "host-already-authoritative",
        username: get().username,
        company,
        enterpriseToken,
        companies: authManager.getCompanies().length ? authManager.getCompanies() : [company],
        // 真名跟账号走，切企业不变；还没拉到时不带，提交后补拉（Q-315）。
        realName: get().profile.realName || undefined,
      });
    } catch (e) {
      logger.warn("[auth] switch company failed", e);
      if (e instanceof AgentAccessDeniedError) {
        await ctx.rejectAgentAdmission(e.companyName);
        return false;
      }
      if (CommandError.is(e) && e.code === ERROR_CODE.AUTH_SCOPE_SWITCH_FAILED) {
        authManager.clearToken();
        await resetUserStores();
        set({
          isAuthenticated: false,
          username: "",
          companies: [],
          activeCompany: null,
          principalKind: null,
          pendingUsername: "",
          ...CREDENTIALS_IDLE,
        });
      }
      set({
        error: switchCompanyFailedMessage(STAGE.HOST_SWITCH, e),
      });
      return false;
    }
  };

  const logout: ReturnType<AuthGet>["logout"] = async () => {
    if (get().logoutPending) return;
    // 先使主界面在途的异步尺寸任务失效，再清 Store。否则布局重置触发的旧任务
    // 可能在 LoginPage 锁定 960×720 后落地，把登录窗口重新撑大。
    setMainWindowSizingSuspended(true);
    logger.debug("[auth] logout start", { scopeRevision: get().scopeRevision });
    set({ logoutPending: true, logoutFailure: null });
    // 先丢掉内存 token：下面 clearActiveIdentity 会改 scopeRevision 让主壳重新挂载，那时
    // isAuthenticated 仍为 true，挂载副作用不能再带上一账号的 token 发请求。后续撤销 / 清理
    // 都走宿主命令，不读这两个 token；广播与企业镜像仍由末尾的 clearToken() 收尾。
    authManager.dropAccessTokens();
    try {
      // 先停宿主同步与推送、再撤凭据：否则撤销到清理之间，SSE 重连与对账会拿着即将失效的
      // token 请求 UB。`sync_deactivate` 在宿主内同步完成作用域失效与 push::stop；失败也继续退出。
      await stopHostSync();
      try {
        // 服务端 session family 的撤销只能由宿主发起：refresh token 只存在于宿主进程。
        // 宿主同时会取消所有在跑的 Agent 流，用户不会看到"已登出但任务还在跑"。
        await revokeHostSession("user logout");
      } catch {
        /* 本地登出必须继续，服务端失败不能把人钉在主界面 */
      }
      ctx.invalidateAttempts();
      ctx.clearPendingLogin();
      const cleared = await ctx.clearStoredSession();
      if (!cleared) {
        set({ logoutFailure: tAuth("logout.cleanupFailed") });
        return;
      }
      const identityCleared = await ctx.clearActiveIdentity();
      if (!identityCleared) {
        set({ logoutFailure: tAuth("logout.cleanupFailed") });
        return;
      }
      try {
        await resetUserStores();
      } catch (e) {
        logger.warn("[auth] reset user stores during logout failed", e);
        set({ logoutFailure: tAuth("logout.cleanupFailed") });
        return;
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
        logoutFailure: null,
        ...CREDENTIALS_IDLE,
        error: "",
      });
      authManager.clearToken();
      logger.debug("[auth] logout committed", { scopeRevision: get().scopeRevision });
    } finally {
      // 登出失败时主界面仍然存在，需要恢复布局尺寸管理；成功时由 LoginPage
      // 持续保持暂停，并在下一次登录卸载时恢复。
      if (get().isAuthenticated) setMainWindowSizingSuspended(false);
      set({ logoutPending: false });
    }
  };
  return { fetchProfile, switchCompany, logout };
}
