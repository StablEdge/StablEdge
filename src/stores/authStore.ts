import { create } from "zustand";
import { authManager } from "../api/auth";
import { syncEntitlementFromCompany } from "./enterpriseEntitlementStore";
import { setEntitlementLogoutProbe } from "./entitlementRefreshGate";
import { resetUserStores } from "./resetUserStores";
import { createAuthStoreContext } from "./authStoreContext";
import { createCredentialActions } from "./authCredentialActions";
import { createRestoreSessionAction } from "./authRestoreAction";
import { createAccountActions } from "./authAccountActions";
import { CREDENTIALS_IDLE, EMPTY_PROFILE, sessionEndMessage } from "./authStoreSupport";
import type { AuthState } from "./authStoreTypes";
import { loadHistory } from "./authPersistence";
import { tAuth } from "../i18n/t";
import { TEAM_AUTH } from "../flavor/teamAuth";
import { onPasswordChangedDetected } from "../api/auth/passwordChanged";
import {
  onPasswordChangeCleared,
  onPasswordChangeRequiredDetected,
} from "../api/auth/passwordChangeRequired";
import { createPasswordChangeActions } from "./authPasswordChange";
import { forgetSelfNames, installSelfNameFocusRefresh } from "./authSelfNames";
import { PASSWORD_CHANGE_IDLE } from "./authPasswordChangePending";

export type { LoginStage, PasswordChangeMode, SubmitCredentialsResult } from "./authLogin";
export { PASSWORD_CHANGE_MODE } from "./authLogin";
export { selectShellAuthenticated } from "./shellAuth";

export const useAuthStore = create<AuthState>((set, get) => {
  const context = createAuthStoreContext(set, get);
  const passwordChange = createPasswordChangeActions(set, get, context);

  authManager.onAuthChange((authenticated, reason) => {
    if (authenticated) return;
    void (async () => {
      context.invalidateAttempts();
      context.clearPendingLogin();
      forgetSelfNames();
      const cleared = await context.clearStoredSession();
      await resetUserStores();
      set({
        isAuthenticated: false,
        username: "",
        profile: { ...EMPTY_PROFILE },
        companies: [],
        activeCompany: null,
        principalKind: null,
        pendingUsername: "",
        ...CREDENTIALS_IDLE,
        ...PASSWORD_CHANGE_IDLE,
        notice: "",
        error: sessionEndMessage(reason, cleared),
      });
      authManager.clearToken(reason);
    })();
  });

  // 他处改密（同步长连接 / HTTP 401 + PASSWORD_CHANGED）：只在已登录时接入单飞登出；
  // 登录 / 恢复途中的同类失败由各自流程按错误处理（见 authSessionProbe）。
  onPasswordChangedDetected((source) => {
    if (get().isAuthenticated) TEAM_AUTH.takeOverPasswordChanged(source);
  });
  // 强制改密（Q-91，4223）：会话仍有效，只转去改密页；宿主标志清除后退出。
  onPasswordChangeRequiredDetected(passwordChange.handleRequired);
  onPasswordChangeCleared(passwordChange.handleCleared);

  authManager.onDeviceConflict(() => {
    void (async () => {
      context.invalidateAttempts();
      context.clearPendingLogin();
      forgetSelfNames();
      const cleared = await context.clearStoredSession();
      await resetUserStores();
      set({
        isAuthenticated: false,
        username: "",
        profile: { ...EMPTY_PROFILE },
        companies: [],
        activeCompany: null,
        principalKind: null,
        pendingUsername: "",
        ...CREDENTIALS_IDLE,
        ...PASSWORD_CHANGE_IDLE,
        notice: "",
        error: cleared ? tAuth("error.deviceConflict") : tAuth("error.deviceConflictKeyringFailed"),
      });
      authManager.clearToken();
    })();
  });
  authManager.onEnterpriseChanged((company) => void syncEntitlementFromCompany(company));
  setEntitlementLogoutProbe(() => get().logoutPending);
  // 真名可能在桌面端之外被改：窗口重新获得焦点时按需重拉（至少隔 5 分钟）。
  installSelfNameFocusRefresh(get, set);

  return {
    isAuthenticated: false,
    username: "",
    profile: { ...EMPTY_PROFILE },
    error: "",
    loading: false,
    loginHistory: loadHistory(),
    companies: [],
    activeCompany: null,
    principalKind: null,
    scopeRevision: 0,
    loginStage: "credentials",
    pendingUsername: "",
    loginCandidates: [],
    selectingCompanyUserUuid: null,
    logoutPending: false,
    logoutFailure: null,
    ...PASSWORD_CHANGE_IDLE,
    notice: "",
    loginLockedUntil: null,
    ...passwordChange.actions,
    ...createAccountActions(set, get, context),
    tryRestoreSession: createRestoreSessionAction(set, get, context),
    ...createCredentialActions(set, get, context),
  };
});

// 重新登录后复位「refresh 会话失效登出」的一次性标记，下一次失效还能再登出。
useAuthStore.subscribe((state, previous) => {
  if (state.isAuthenticated && !previous.isAuthenticated) TEAM_AUTH.rearmCredentialSessionLogout();
});
