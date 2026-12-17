/**
 * 状态条的推导（远端控制页 UI 稿 v4）：远端控制一级页和设置 › 接入共用。
 *
 * 状态条只有一行：运行情况 +「N 个账号要处理」+ 开关。哪个账号出了什么问题只写在那张卡片上
 * （`accountHealth.ts`），状态条下面不再逐条列。全局状态沿用宿主的 7 种，并且要和开关一致：
 * 开关开着、连接器却没跑起来、又有账号要处理时，叫「启动失败」，不叫「已停止」。
 */
import type {
  ChannelConfig,
  ConnectorLifecycleState,
  ConnectorStatus,
} from "../../generated/commands";
import type { StatusTagTone } from "../../shared/ui/StatusTag";

const ERROR_STATES: ReadonlySet<ConnectorLifecycleState> = new Set([
  "degraded",
  "backoff",
  "failed",
]);

/** 连接器没在跑的状态：开关开着时落在这里就是「没起来」。 */
const NOT_RUNNING_STATES: ReadonlySet<ConnectorLifecycleState> = new Set([
  "disabled",
  "stopped",
  "failed",
]);

const STATE_TONE: Record<ConnectorLifecycleState, StatusTagTone> = {
  disabled: "off",
  stopped: "off",
  starting: "wait",
  healthy: "ok",
  degraded: "bad",
  backoff: "wait",
  failed: "bad",
};

export const ATTENTION_LABEL_KEY = "channel.statusBar.attention";
const FAILED_LABEL_KEY = "channel.state.failed";

export interface ConnectorSummary {
  tone: StatusTagTone;
  labelKey: string;
  /** 要处理的账号数；大于 0 时在运行情况后面接「· N 个账号要处理」。 */
  attention: number;
  /** 出错时才给「立即重试」。 */
  retry: boolean;
}

/**
 * @param startBlocked 宿主报了至少一个账号「这次没跑起来」（缺少凭据 / 要重新授权 / 启动失败）。
 *   只有它成立时才把没在跑的连接器说成「启动失败」：刚打开开关、还没启动过时仍是「已停止」。
 */
export function connectorSummary(
  status: ConnectorStatus | null,
  enabled: boolean,
  attention: number,
  startBlocked = false,
): ConnectorSummary | null {
  if (!status) return null;
  if (!enabled) {
    return { tone: "off", labelKey: "channel.state.disabled", attention: 0, retry: false };
  }
  if (NOT_RUNNING_STATES.has(status.state) && startBlocked && attention > 0) {
    return { tone: "bad", labelKey: FAILED_LABEL_KEY, attention, retry: true };
  }
  const tone = status.state === "healthy" && attention > 0 ? "wait" : STATE_TONE[status.state];
  return {
    tone,
    labelKey: `channel.state.${status.state}`,
    attention,
    retry: ERROR_STATES.has(status.state),
  };
}

/** 「复制诊断信息」：状态 + 账号概况，不含凭据、会话 id 与备注。 */
export function connectorDiagnostics(
  status: ConnectorStatus | null,
  config: ChannelConfig | null,
): string {
  const accounts = (config?.accounts ?? []).map((account) => ({
    provider: account.provider,
    accountId: account.account_id,
    enabled: account.enabled !== false,
    permission: account.permission ?? null,
    modelSet: Boolean(account.model_key),
    sessions: account.outbound_peer_allowlist?.length ?? 0,
  }));
  return JSON.stringify({ enabled: config?.enabled ?? false, status, accounts }, null, 2);
}
