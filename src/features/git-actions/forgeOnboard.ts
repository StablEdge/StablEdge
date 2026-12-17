/**
 * 代码托管账号快速接入（Q333 / Q335 / Q-150）：从 GitHub CLI、GitLab CLI 导入，GitHub 设备码登录。
 *
 * - 都由用户点击触发；令牌由宿主读取 / 轮询、校验后写入 Keyring，前端只拿到账号元数据；
 * - 设备码：宿主在后台按平台要求的间隔轮询，前端只按节奏调 `forge_oauth_poll` 取结果，
 *   关闭弹窗即 `forge_oauth_cancel`；
 * - 成功后把账号合并进 `useForgeStore` 的列表（与手填令牌同一份缓存、同一个账号作用域）。
 */
import type { ForgeAccountInfo, ForgeOAuthStart, ForgePlatform } from "../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useForgeStore } from "./forgeStore";
import { errorNotice, type GitNotice } from "./gitActionsNotice";

/** 前端查询设备码结果的间隔（毫秒）：只查宿主内存，不打到平台。 */
export const DEVICE_POLL_MS = 2_000;

export type DeviceFlowPoll =
  | { status: "pending" }
  | { status: "done"; account: ForgeAccountInfo }
  | { status: "error"; notice: GitNotice };

function upsert(account: ForgeAccountInfo, generation: number): void {
  if (!isCurrentAccountScopeGeneration(generation)) return;
  useForgeStore.setState((s) => ({
    accounts: [...s.accounts.filter((a) => a.key !== account.key), account],
  }));
}

/** 从本机命令行工具导入时要说清的：哪台服务器，以及这台服务器是不是确认过走明文 http。 */
export interface CliImportInput {
  host: string;
  allowInsecureHttp?: boolean;
}

/**
 * 从 GitHub CLI 导入账号（github.com 或 GitHub Enterprise Server）；失败返回提示
 * （gh 未安装 / 未登录 / 短期令牌等有专门文案）。
 * `reference` 为真是高级选项「跟随 GitHub CLI 的登录」：不另存独立的令牌，宿主每次使用前向 gh 核对。
 */
export async function importFromGh(
  input: CliImportInput & { reference?: boolean },
): Promise<GitNotice | null> {
  const generation = currentAccountScopeGeneration();
  try {
    const account = await invokeCmd(CMD.FORGE_GH_IMPORT, {
      host: input.host.trim(),
      reference: input.reference ?? false,
      allowInsecureHttp: input.allowInsecureHttp ?? false,
      scopeToken: requireAccountScopeToken(),
    });
    upsert(account, generation);
    return null;
  } catch (error) {
    return errorNotice(error);
  }
}

/**
 * 从 GitLab CLI 导入账号（gitlab.com 或自建）：只导用个人令牌登录的；glab 是用浏览器登录的返回
 * `FORGE_GLAB_TOKEN_EXPIRING` 的提示，界面当场引导改为粘贴个人令牌。
 */
export async function importFromGlab(input: CliImportInput): Promise<GitNotice | null> {
  const generation = currentAccountScopeGeneration();
  try {
    const account = await invokeCmd(CMD.FORGE_GLAB_IMPORT, {
      host: input.host.trim(),
      allowInsecureHttp: input.allowInsecureHttp ?? false,
      scopeToken: requireAccountScopeToken(),
    });
    upsert(account, generation);
    return null;
  } catch (error) {
    return errorNotice(error);
  }
}

/** 开始设备码登录；平台不支持时返回 `FORGE_NOT_SUPPORTED` 提示（前端改走令牌创建页）。 */
export async function startDeviceFlow(
  platform: ForgePlatform,
  host: string,
): Promise<{ start: ForgeOAuthStart } | { notice: GitNotice }> {
  try {
    const start = await invokeCmd(CMD.FORGE_OAUTH_START, {
      platform,
      host,
      scopeToken: requireAccountScopeToken(),
    });
    return { start };
  } catch (error) {
    return { notice: errorNotice(error) };
  }
}

/** 查一次设备码结果；完成时账号已由宿主写入 Keyring，这里合并进列表。 */
export async function pollDeviceFlow(flowId: string): Promise<DeviceFlowPoll> {
  const generation = currentAccountScopeGeneration();
  try {
    const result = await invokeCmd(CMD.FORGE_OAUTH_POLL, {
      flowId,
      scopeToken: requireAccountScopeToken(),
    });
    if (!result.completed || !result.account) return { status: "pending" };
    upsert(result.account, generation);
    return { status: "done", account: result.account };
  } catch (error) {
    return { status: "error", notice: errorNotice(error) };
  }
}

/** 取消设备码登录（关闭弹窗时调用）；失败只记日志。 */
export function cancelDeviceFlow(flowId: string): void {
  invokeCmd(CMD.FORGE_OAUTH_CANCEL, { flowId }).catch((error: unknown) =>
    logger.warn("[forge] 取消设备码登录失败:", error),
  );
}
