import { authManager } from "../api/auth";

/**
 * 权益刷新的前置闸门：退出登录进行中（由 authStore 注册判定），或既没有企业 token、也不是
 * 个人会话（Q-305）时，不发权益请求。单独成文件，避免权益 store 反向依赖 authStore 形成环。
 */
let logoutPending: () => boolean = () => false;

/** authStore 创建时注册「是否正在退出登录」的判定。 */
export function setEntitlementLogoutProbe(probe: () => boolean): void {
  logoutPending = probe;
}

export function entitlementRefreshBlocked(): boolean {
  if (logoutPending()) return true;
  return !authManager.getEnterpriseToken() && !authManager.isPersonalSession?.();
}
