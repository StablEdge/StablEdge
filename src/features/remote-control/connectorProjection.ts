/**
 * 连接器整体状态 → 账号卡片（远端控制页去掉顶部状态条以后，整体异常只能写在卡片上）。
 *
 * 宿主有两路状态：按账号的账本（`channel_account_inbound_status`，只收带 `provider` /
 * `account_id` 的状态帧）和整进程的 `ConnectorStatus`。
 *
 * 分工（T-0452 定论）：带账号的降级走宿主账本，不在这里投——各渠道收消息断开、凭据被拒、
 * 微信 token 过期、企微被顶下线、代理 URL 无效都带账号上报，由账本落到对应卡片。本投影只兜底
 * 进程级故障：控制帧非法、连接器进程 starting / backoff / failed，以及有意不带账号的飞书身份
 * 降级（`CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED`，见 `connector_app/providers/registry.py` 的
 * `process_degrade`）。投法：
 *
 * - 码里带渠道名（`CHANNEL_PROVIDER_WECHAT_*`）→ 只投到这个渠道的账号；
 * - 码不带渠道名或没有码 → 投到所有启用的账号；
 * - 码已经记在某个账号的账本条目上 → 已经在那张卡片上了，不再摊到别处。
 */
import type { ConnectorLifecycleState, ConnectorStatus } from "../../generated/commands";
import { CHANNEL_CATALOG } from "./channelCatalog";

const PROVIDER_CODE_PREFIX = "CHANNEL_PROVIDER_";
const CODE_SEPARATOR = "_";

/** 会投到卡片上的整进程状态：在起、出错、等重试。 */
const PROJECTED_STATES: ReadonlySet<ConnectorLifecycleState> = new Set([
  "starting",
  "degraded",
  "backoff",
  "failed",
]);

export interface ConnectorIssue {
  state: ConnectorLifecycleState;
  code: string | null;
}

/** 码属于哪个渠道；通用码（不带渠道名）返回 `null`。 */
export function providerOfCode(code: string): string | null {
  for (const { provider } of CHANNEL_CATALOG) {
    if (!provider) continue;
    const prefix = `${PROVIDER_CODE_PREFIX}${provider.toUpperCase()}${CODE_SEPARATOR}`;
    if (code.startsWith(prefix)) return provider;
  }
  return null;
}

/** 这个渠道的账号要不要因为整进程状态显示异常 / 连接中；不受影响时为 `null`。 */
export function connectorIssueFor(
  provider: string,
  connector: ConnectorStatus | null | undefined,
  accountCodes: ReadonlyMap<string, string> | undefined,
): ConnectorIssue | null {
  if (!connector || !PROJECTED_STATES.has(connector.state)) return null;
  const code = connector.error_code ?? null;
  if (code && [...(accountCodes?.values() ?? [])].includes(code)) return null;
  const owner = code ? providerOfCode(code) : null;
  if (owner && owner !== provider) return null;
  return { state: connector.state, code };
}
