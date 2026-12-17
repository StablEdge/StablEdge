import type { CompanyContext, RefreshTtlDays } from "../api/auth/userBackend";
import type { UserProfile } from "../entities/auth/types";
import type { LoginStage, PasswordChangeMode, SubmitCredentialsResult } from "./authLogin";
import type { PrincipalKind } from "./authPrincipal";

export interface AuthState {
  isAuthenticated: boolean;
  username: string;
  profile: UserProfile;
  error: string;
  loading: boolean;
  loginHistory: string[];
  companies: CompanyContext[];
  activeCompany: CompanyContext | null;
  /** 当前身份是个人还是企业（Q-305）；未登录为 `null`。判断个人 / 企业一律看它。 */
  principalKind: PrincipalKind | null;
  scopeRevision: number;
  loginStage: LoginStage;
  pendingUsername: string;
  loginCandidates: CompanyContext[];
  selectingCompanyUserUuid: string | null;
  logoutPending: boolean;
  logoutFailure: string | null;
  /** 强制改密页（Q-91）；非 `null` 时主壳不显示主界面。 */
  passwordChangeMode: PasswordChangeMode | null;
  passwordChangeError: string;
  passwordChangeSubmitting: boolean;
  /** 登录页提示（非错误样式），如「密码已修改，请用新密码登录」。 */
  notice: string;
  /** 登录锁定（4222）截止时刻（毫秒时间戳）；未锁定为 `null`。 */
  loginLockedUntil: number | null;
  login: (username: string, password: string, refreshTtlDays: RefreshTtlDays) => Promise<boolean>;
  submitCredentials: (
    username: string,
    password: string,
    refreshTtlDays: RefreshTtlDays,
  ) => Promise<SubmitCredentialsResult>;
  selectLoginCompany: (companyUserUuid: string) => Promise<boolean>;
  cancelPendingLogin: () => Promise<void>;
  logout: () => Promise<void>;
  tryRestoreSession: () => Promise<boolean>;
  fetchProfile: () => Promise<void>;
  switchCompany: (companyUserUuid: string) => Promise<boolean>;
  /** 提交强制改密；改密生效且标志已清、流程继续时为 `true`。 */
  submitPasswordChange: (oldPassword: string, newPassword: string) => Promise<boolean>;
  /** 放弃改密：pending 回登录页，宿主会话走登出。 */
  leavePasswordChange: () => Promise<void>;
  /** 锁定倒计时走完后解除登录按钮禁用。 */
  clearLoginLock: () => void;
  /** 用邀请码加入企业后退出（支5c，入口在账户菜单）：登录页提示「已加入企业，请重新登录」。 */
  noteInviteJoined: () => void;
}

export type AuthSet = (
  partial: Partial<AuthState> | ((state: AuthState) => Partial<AuthState>),
) => void;
export type AuthGet = () => AuthState;
