/**
 * `api/auth` 域 barrel。
 *
 * P6-4：把扁平 `src/api/{AuthManager,serverRegistry}.ts` 归档到 `src/api/auth/`；
 * 域内文件保留各自命名（`AuthManager` / `serverRegistry`），不增空抽象层。
 */
export { authManager } from "./AuthManager";
export {
  autoRoute,
  fallbackServer,
  getActiveServer,
  routeServerOnce,
  type ActiveServer,
  type ServerEntry,
} from "./serverRegistry";
export {
  UserBackendError,
  USER_BACKEND_CODE,
  opLogin,
  opCompanies,
  opSwitchCompany,
  opRefresh,
  opLogout,
  type CompanyContext,
} from "./userBackend";
