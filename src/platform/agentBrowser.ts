import type { BackendKind } from "../generated/commands";
import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** 当前生效的 agent 浏览器后端：直接用生成的宿主类型，不再手抄（11-23：手抄值曾与宿主对不上）。 */
export type AgentBrowserBackend = BackendKind;

/** agent 浏览器的登录态策略（与宿主 `LoginMode` 对齐）。 */
export type AgentBrowserLoginMode = "auto" | "ask" | "off";

/** 设置页展示的 agent 浏览器状态（与宿主 `AgentBrowserSettings` 对齐）。 */
export interface AgentBrowserSettings {
  loginMode: AgentBrowserLoginMode;
  /** 「询问」模式下已按站点记住选择的数量。 */
  rememberedSites: number;
  backend: AgentBrowserBackend;
  /** CDP 后端实际启动的浏览器（如 `Google Chrome`）；其它后端为 `null`。 */
  engineName: string | null;
  /** 当前后端能否与内嵌浏览器同步 Cookie（macOS 的 CDP 后端暂为 `false`）。 */
  cookieSyncSupported: boolean;
  /** 「询问」档能否提供「本机 Edge 登录态」来源（macOS 为 `false`）。 */
  systemEdgeImportSupported: boolean;
  /** 「不共享」时独立身份能否跨重启保留（macOS 14 以下的内置 WebKit 为 `false`）。 */
  isolatedIdentityPersistent: boolean;
  profileDir: string;
  activeSessions: number;
}

export async function getAgentBrowserSettings(): Promise<AgentBrowserSettings> {
  return invokeCommand<AgentBrowserSettings>(CMD.AGENT_BROWSER_SETTINGS_GET);
}

/** 切换登录态策略；宿主会回写 Cookie、关停 agent 浏览器进程并按需清理共享 profile。 */
export async function setAgentBrowserLoginMode(
  loginMode: AgentBrowserLoginMode,
): Promise<AgentBrowserSettings> {
  return invokeCommand<AgentBrowserSettings>(CMD.AGENT_BROWSER_SETTINGS_SET, {
    loginMode,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 忘掉「询问」模式下按站点记住的选择，下次打开这些站点会重新询问。 */
export async function clearAgentBrowserLoginChoices(): Promise<AgentBrowserSettings> {
  return invokeCommand<AgentBrowserSettings>(CMD.AGENT_BROWSER_LOGIN_CHOICES_CLEAR, {
    scopeToken: requireAccountScopeToken(),
  });
}
