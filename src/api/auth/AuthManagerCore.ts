import { emitUiEvent } from "../../platform/emit";
import { EVENT, type AuthLogoutEvent, type AuthTokenUpdatedEvent } from "../../platform/events";
import { clearLegacyLocalStorage } from "../../stores/authPersistence";
import { clearSelectedCompany, saveSelectedCompany } from "../../stores/selectedCompany";
import type { SessionEndReason } from "./passwordChanged";
import type { CompanyContext, OpContext } from "./userBackend";

/** 登录态变化回调；`reason` 只在会话被服务端判死且原因明确时给出（如他处改密）。 */
export type AuthChangeCallback = (authenticated: boolean, reason?: SessionEndReason) => void;

/** `validateSession` 的结论：可用 / 确定失效 / 说不清（保留会话重试）。 */
export type SessionCheck = "valid" | "invalid" | "transient";

/**
 * AuthManager 的状态层。
 *
 * # 它现在是宿主状态的镜像，不是权威
 *
 * `_userAccess` / `_enterpriseAccess` 只是**宿主当前视图的缓存**，用来让
 * `headers()` 保持同步（大量调用方依赖这一点）。真正的权威在 Rust
 * `CredentialBroker`：refresh token 只存在于宿主进程，`refresh` 与 `switch_company`
 * 也只在那里发生。
 *
 * 因此本类**不再**持有 refresh token、不再跑刷新定时器、不再向 Sidecar 推凭据。
 * 旧设计里这三件事共同制造了一个"前端以为 token 还新鲜、宿主已经换过"的窗口，而那
 * 个窗口正是流式偶发 401 的来源。
 */
export abstract class AuthManagerCore {
  /** user-first access：列企业、切企业、读本人资料。宿主视图的镜像。 */
  protected _userAccess: string | null = null;
  /** enterprise access：调 DAB 企业能力。宿主视图的镜像。 */
  protected _enterpriseAccess: string | null = null;
  protected _username: string | null = null;
  protected _userUuid: string | null = null;
  protected _companies: CompanyContext[] = [];
  protected _activeCompany: CompanyContext | null = null;
  /** 已提交的是个人会话（Q-305）：没有企业 token，DAB 请求带 user token。 */
  protected _personal = false;
  protected _deviceId: string | null = null;
  protected _baseUrl = "";
  protected _serverBaseUrl = "";
  protected _agentUrl = "";
  protected _onAuthChange: AuthChangeCallback | null = null;
  protected _onDeviceConflict: (() => void) | null = null;
  protected _onEnterpriseChanged: ((company: CompanyContext | null) => void) | null = null;

  // --- public getters ---

  /**
   * 给 sidecar / video / 旧调用方的"当前工作 token"。
   * 有 enterprise 时优先它（DAB 模型目录只认 enterprise_access）。
   */
  getToken(): string | null {
    return this._enterpriseAccess || this._userAccess;
  }

  getUserAccessToken(): string | null {
    return this._userAccess;
  }

  getEnterpriseToken(): string | null {
    return this._enterpriseAccess;
  }

  getCompanies(): CompanyContext[] {
    return this._companies;
  }

  getActiveCompany(): CompanyContext | null {
    return this._activeCompany;
  }

  /** 当前是个人会话（不是「还没切企业」）。 */
  isPersonalSession(): boolean {
    return this._personal;
  }

  getUserUuid(): string | null {
    return this._userUuid;
  }

  setSessionUsername(username: string | null) {
    this._username = username || null;
  }

  setUserUuid(uuid: string | null) {
    this._userUuid = uuid || null;
  }

  get deviceId(): string | null {
    return this._deviceId;
  }

  get baseUrl(): string {
    return this._baseUrl;
  }

  get serverBaseUrl(): string {
    return this._serverBaseUrl;
  }

  get agentUrl(): string {
    return this._agentUrl;
  }

  // --- callbacks ---

  onAuthChange(cb: AuthChangeCallback) {
    this._onAuthChange = cb;
  }

  onDeviceConflict(cb: () => void) {
    this._onDeviceConflict = cb;
  }

  onEnterpriseChanged(cb: (company: CompanyContext | null) => void) {
    this._onEnterpriseChanged = cb;
  }

  // --- configuration ---

  setServerInfo(serverBaseUrl: string, agentUrl: string) {
    this._serverBaseUrl = serverBaseUrl;
    this._baseUrl = `${serverBaseUrl.replace(/\/$/, "")}/api/v1`;
    this._agentUrl = agentUrl;
  }

  setDeviceId(id: string) {
    this._deviceId = id;
  }

  protected opCtx(token: string | null = this._userAccess): OpContext {
    return { baseUrl: this._baseUrl, token, deviceId: this._deviceId };
  }

  // --- token lifecycle ---

  /**
   * 更新 user-first access 的本地镜像。
   *
   * 仅用于登录途中（会话尚未移交宿主）与从宿主读回后的同步。**不会**触发刷新调度或
   * 凭据推送——那些都已经是宿主的职责。
   */
  async setToken(token: string) {
    this._userAccess = token;
    const payload: AuthTokenUpdatedEvent = { token: this.getToken() ?? token };
    emitUiEvent(EVENT.UI.AUTH_TOKEN_UPDATED, payload).catch(() => {});
  }

  setEnterpriseAccess(token: string | null, company?: CompanyContext | null) {
    this._enterpriseAccess = token;
    if (company) this._activeCompany = company;
  }

  /**
   * 一次写入已完成的企业会话镜像，再广播 token 并触发企业变化。
   *
   * 会话向宿主的移交由 `authStoreContext.persistCompanySession` 负责，**必须**先于本
   * 调用完成：先让宿主成为权威，再更新 UI 镜像，中间就不存在"UI 已登录但宿主还没有
   * 凭据"的窗口。
   */
  commitEnterpriseSession(session: {
    userAccess: string;
    enterpriseAccess: string;
    username: string | null;
    userUuid: string;
    companies: CompanyContext[];
    company: CompanyContext;
  }): void {
    this._userAccess = session.userAccess;
    this._enterpriseAccess = session.enterpriseAccess;
    this._username = session.username;
    this._userUuid = session.userUuid;
    this._companies = session.companies;
    this._activeCompany = session.company;
    this._personal = false;
    saveSelectedCompany({
      userUuid: session.userUuid,
      companyUuid: session.company.companyUuid,
      companyUserUuid: session.company.companyUserUuid,
    });
    this._onEnterpriseChanged?.(session.company);
    const payload: AuthTokenUpdatedEvent = {
      token: this.getToken() ?? session.enterpriseAccess,
    };
    emitUiEvent(EVENT.UI.AUTH_TOKEN_UPDATED, payload).catch(() => {});
  }

  /** 个人会话镜像（Q-305）：没有企业与企业 token，不记上次选的企业；须在移交宿主之后调用。 */
  commitPersonalSession(s: { userAccess: string; username: string | null; userUuid: string }) {
    this._userAccess = s.userAccess;
    this._enterpriseAccess = null;
    this._username = s.username;
    this._userUuid = s.userUuid;
    this._companies = [];
    this._activeCompany = null;
    this._personal = true;
    this._onEnterpriseChanged?.(null);
    const payload: AuthTokenUpdatedEvent = { token: s.userAccess };
    emitUiEvent(EVENT.UI.AUTH_TOKEN_UPDATED, payload).catch(() => {});
  }

  /**
   * 卸下内存镜像：不清 selectedCompany、不广播 AUTH_LOGOUT。
   * 用于恢复后发现需要用户重新选企，或取消尚未完成的登录。
   */
  detachSession(): {
    userAccess: string | null;
    username: string | null;
    userUuid: string | null;
    companies: CompanyContext[];
  } {
    const snapshot = {
      userAccess: this._userAccess,
      username: this._username,
      userUuid: this._userUuid,
      companies: this._companies,
    };
    this._clearMirror();
    this._onEnterpriseChanged?.(null);
    return snapshot;
  }

  /**
   * 清除本地镜像并广播登出事件。
   *
   * 宿主侧的会话撤销由 `authAccountActions.logout` 经 `revokeHostSession` 完成；本方法
   * 只负责 UI 侧收尾。`reason` 随 `AUTH_LOGOUT` 广播，其它窗口据此展示同一条提示。
   */
  clearToken(reason?: SessionEndReason) {
    this._clearMirror();
    clearLegacyLocalStorage();
    clearSelectedCompany();
    this._onEnterpriseChanged?.(null);
    const payload: AuthLogoutEvent = reason ? { reason } : {};
    emitUiEvent(EVENT.UI.AUTH_LOGOUT, payload).catch(() => {});
  }

  /**
   * 会话已被服务端判死（refresh `4219` / `4220`）：本窗口走与跨窗口登出相同的
   * `onAuthChange(false)` 收尾（清 keyring 会话、重置用户态、提示「登录已过期」）。收尾末尾的
   * `clearToken()` 广播 `AUTH_LOGOUT`，其它窗口经 `AuthManagerRuntime` 的监听一起登出。
   * 宿主会话的撤销由调用方（`features/auth/credentialSessionLogout`）先做。
   * 他处改密（`4221` / `PASSWORD_CHANGED`）时带 `reason`，提示换成「密码已修改，请重新登录」。
   */
  expireSession(reason?: SessionEndReason): void {
    this._notifySessionEnded(reason);
  }

  /** `onAuthChange(false)`；有原因时才带第二个参数，缺省调用形状与 0077 之前一致。 */
  protected _notifySessionEnded(reason?: SessionEndReason): void {
    if (reason) this._onAuthChange?.(false, reason);
    else this._onAuthChange?.(false);
  }

  /**
   * 只丢掉内存里的两个 access token（不广播、不清企业 / selectedCompany）。退出登录一开始调用：
   * 退出过程中按 `scopeRevision` 重新挂载的组件不会再带上一账号的 token 发请求。
   */
  dropAccessTokens() {
    this._userAccess = null;
    this._enterpriseAccess = null;
  }

  protected _clearMirror() {
    this._userAccess = null;
    this._enterpriseAccess = null;
    this._username = null;
    this._userUuid = null;
    this._companies = [];
    this._activeCompany = null;
    this._personal = false;
  }

  // --- headers helper ---

  /** userbackend 请求：必须带 user-first access，不能带企业 token。 */
  headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Client-Platform": "stabledge-desktop",
      ...extra,
    };
    if (this._userAccess) h["Authorization"] = `Bearer ${this._userAccess}`;
    if (this._deviceId) h["X-Device-Id"] = this._deviceId;
    return h;
  }

  /** DAB 请求：必须带 enterprise access。尚未切企业时回落 user-first，让 403 触发补切。 */
  agentHeaders(extra?: Record<string, string>): Record<string, string> {
    const h = this.headers(extra);
    if (this._enterpriseAccess) h["Authorization"] = `Bearer ${this._enterpriseAccess}`;
    return h;
  }
}
