import type { BackendKind } from "../generated/commands";
import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { isLinuxHost } from "./hostPlatform";
import { invokeCommand } from "./invoke";

/** 当前生效的 agent 浏览器后端：直接用生成的宿主类型，不再手抄（11-23：手抄值曾与宿主对不上）。 */
export type AgentBrowserBackend = BackendKind;

/** agent 浏览器的登录态策略（与宿主 `LoginMode` 对齐）。 */
export type AgentBrowserLoginMode = "auto" | "ask" | "off";

/**
 * 本机能选的登录态档位。Linux 首版不提供「询问」（宿主 `PER_SITE_ASK_OFFERED` 是同一条规矩：
 * 直接调命令选它会被拒绝，存着的「询问」按「不共享」返回）。`linux` 不传按本机判定。
 */
export function agentBrowserLoginModes(linux: boolean = isLinuxHost()): AgentBrowserLoginMode[] {
  return linux ? ["auto", "off"] : ["auto", "ask", "off"];
}

/** 设置页展示的 agent 浏览器状态（与宿主 `AgentBrowserSettings` 对齐）。 */
export interface AgentBrowserSettings {
  loginMode: AgentBrowserLoginMode;
  /** 「询问」模式下已按站点记住选择的数量。 */
  rememberedSites: number;
  backend: AgentBrowserBackend;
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
