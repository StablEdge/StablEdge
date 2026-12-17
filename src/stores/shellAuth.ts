import { BUILD_CAPS } from "../platform/buildFlavor";
import type { AuthState } from "./authStoreTypes";

/**
 * 主壳是否显示主界面：已登录且不在强制改密页（Q-91）。
 * 没有账号登录能力的形态（StablEdge Me）恒为 true：宿主与 sidecar 用本地默认账号，不出登录页。
 * 单独成文件：形态单测只导入这里，不用冷加载整棵 authStore 依赖树。
 */
export const selectShellAuthenticated = (
  state: Pick<AuthState, "isAuthenticated" | "passwordChangeMode">,
): boolean =>
  !BUILD_CAPS.ACCOUNT_LOGIN || (state.isAuthenticated && state.passwordChangeMode === null);
