/**
 * 一个渠道账号此刻的真实状态（远端控制页 UI 稿 v4）：卡片右上的标签、底部提示条和处理按钮。
 *
 * 标签：正常 / 要处理 / 未配置完 / 登录失效 / 连不上 / 连接中 / 只发送 / 已停用 / 已暂停（UI 稿 11-06）。
 * 总开关关着 → 已暂停（灰，不给动作，页头横幅负责「恢复接收」）；账号停用 → 已停用 + 「启用」。
 * 一种状态一个动作：卡片底部只放一句话加一个按钮。
 *
 * 平台拒绝了凭据（微信 token 被吊销等）标「登录失效」，只给「重新扫码 / 更新凭据」一个按钮：
 * 这时重启连接器没有用，再给「立即重试」只会让人白点（用户 11-05 反馈 F1）。
 *
 * 原因全部来自机读字段，不匹配文案：宿主按账号给的 `error_code`（启动时跳过的原因见
 * `channelAccountErrorCodes.ts`，运行中收消息连接断开的原因是连接器上报的码）、连接器整体状态
 * （没带账号的降级帧，见 `connectorProjection.ts`）、凭据存在性、模型字段与待批准会话数。
 */
import type {
  ChannelConfig,
  ConnectorAccountConfig,
  ConnectorStatus,
  PendingPeer,
} from "../../generated/commands";
import {
  CHANNEL_ACCOUNT_ERROR,
  CHANNEL_CREDENTIAL_REJECTED_CODES,
} from "../../platform/channelAccountErrorCodes";
import { CHANNEL_CATALOG } from "./channelCatalog";
import { connectorIssueFor, type ConnectorIssue } from "./connectorProjection";
import { accountInboundKey } from "./useAccountInboundMissing";

export type AccountTag =
  | "ok"
  | "attention"
  | "setup"
  | "expired"
  | "unreachable"
  | "connecting"
  | "sendOnly"
  | "disabled"
  | "paused";
export type AccountProblem =
  | "secretMissing"
  | "expired"
  | "needsReauth"
  | "startFailed"
  | "unreachable"
  | "modelMissing";
/**
 * 提示条右侧的唯一按钮：更新凭据 / 重新扫码 / 去放行 / 立即重试 / 选模型 / 启用。
 */
export type AccountAction = "credential" | "rescan" | "approve" | "retry" | "model" | "enable";

export interface AccountHealth {
  tag: AccountTag | null;
  problem: AccountProblem | null;
  /** 连不上时宿主给的原因码，提示条据此出人话。 */
  code: string | null;
  action: AccountAction | null;
  /** 该账号待批准的新会话数（只在没有别的问题时提示）。 */
  pending: number;
  /** 卡片上给「立即重试」（重启连接器，与原顶部状态条同一个调用）。 */
  retry: boolean;
}

/** 卡片底部的唯一按钮：问题自带的动作优先，其次是重试。 */
export function primaryAction(health: AccountHealth): AccountAction | null {
  return health.action ?? (health.retry ? "retry" : null);
}

export const ACCOUNT_TAG_KEYS: Record<AccountTag, string> = {
  ok: "channel.accountTag.ok",
  attention: "channel.accountTag.attention",
  setup: "channel.accountTag.setup",
  expired: "channel.accountTag.expired",
  unreachable: "channel.accountTag.unreachable",
  connecting: "channel.accountTag.connecting",
  sendOnly: "channel.accountTag.sendOnly",
  disabled: "channel.accountTag.disabled",
  paused: "channel.accountTag.paused",
};

export const ACCOUNT_PROBLEM_KEYS: Record<AccountProblem, string> = {
  secretMissing: "channel.issues.secretMissing",
  expired: "channel.accountTag.expired",
  needsReauth: "channel.issues.needsReauth",
  startFailed: "channel.issues.startFailed",
  unreachable: "channel.issues.inboundMissing",
  modelMissing: "channel.issues.modelMissing",
};

export const ACCOUNT_ACTION_KEYS: Record<AccountAction, string> = {
  credential: "channel.issues.actionCredential",
  rescan: "channel.issues.actionRescan",
  approve: "channel.issues.actionApprove",
  retry: "channel.statusBar.retry",
  model: "channel.issues.actionModel",
  enable: "channel.statusBar.enable",
};

const NO_HEALTH: AccountHealth = {
  tag: null,
  problem: null,
  code: null,
  action: null,
  pending: 0,
  retry: false,
};

export interface AccountHealthInput {
  account: ConnectorAccountConfig;
  /** 总开关。 */
  masterEnabled: boolean;
  /** `undefined` = 还没查到，不算缺。 */
  secretPresent: boolean | undefined;
  /** 宿主按账号给的原因码（`channel_account_inbound_status`）。 */
  code: string | null | undefined;
  pending: number;
  /** 连接器整体状态投到这个账号上的部分（`connectorIssueFor`）；不受影响时缺省。 */
  connector?: ConnectorIssue | null;
}

export function accountHealth({
  account,
  masterEnabled,
  secretPresent,
  code,
  pending,
  connector,
}: AccountHealthInput): AccountHealth {
  if (!masterEnabled) return { ...NO_HEALTH, tag: "paused" };
  if (!account.enabled) return { ...NO_HEALTH, tag: "disabled", action: "enable" };
  const entry = CHANNEL_CATALOG.find((item) => item.provider === account.provider);
  const reauth: AccountAction = entry?.qrLogin ? "rescan" : "credential";
  const actionFor = (reason: string | null) =>
    reason && CHANNEL_CREDENTIAL_REJECTED_CODES.has(reason) ? reauth : null;
  const issue = (
    tag: AccountTag,
    problem: AccountProblem | null,
    action: AccountAction | null,
    reason: string | null = code ?? null,
    retry = false,
  ): AccountHealth => ({ tag, problem, code: reason, action, pending: 0, retry });

  // 刚补完凭据、连接器还没重启的那几秒里，宿主还挂着上一次启动时的「缺凭据」：以现在的存在性为准。
  const live = secretPresent === true && code && CREDENTIAL_SKIP_CODES.has(code) ? null : code;
  if (live === CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_NEEDS_REAUTH) {
    return issue("attention", "needsReauth", reauth);
  }
  if (
    live === CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_CREDENTIAL_MISSING ||
    secretPresent === false
  ) {
    return issue("attention", "secretMissing", reauth);
  }
  if (live === CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_START_FAILED) {
    return issue("unreachable", "startFailed", null, live, true);
  }
  if (live && actionFor(live)) return issue("expired", "expired", reauth, live);
  if (live) return issue("unreachable", "unreachable", null, live, true);
  if (connector) return connectorHealth(connector, actionFor(connector.code), issue);
  if (!account.model_key) return issue("setup", "modelMissing", "model");
  const tag: AccountTag = entry?.direction === "sendOnly" ? "sendOnly" : "ok";
  // 只有「先问我」的账号才会攒待放行会话；自动放行的老配置不提示（缺省按自动）。
  const manual = account.peer_approval === "manual";
  const waiting = manual ? pending : 0;
  return { ...NO_HEALTH, tag, action: waiting > 0 ? "approve" : null, pending: waiting };
}

type IssueOf = (
  tag: AccountTag,
  problem: AccountProblem | null,
  action: AccountAction | null,
  reason: string | null,
  retry: boolean,
) => AccountHealth;

/**
 * 整进程状态落到卡片：在起 → 连接中；凭据被拒 → 登录失效；等重试 → 连接中 + 原因；
 * 出错 → 连不上 + 原因。
 */
function connectorHealth(
  { state, code }: ConnectorIssue,
  action: AccountAction | null,
  issue: IssueOf,
): AccountHealth {
  if (state === "starting") return issue("connecting", null, null, null, false);
  if (action) return issue("expired", "expired", action, code, false);
  if (state === "backoff") {
    return issue("connecting", code ? "unreachable" : null, action, code, true);
  }
  return issue("unreachable", "unreachable", action, code, true);
}

const CREDENTIAL_SKIP_CODES: ReadonlySet<string> = new Set([
  CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_CREDENTIAL_MISSING,
  CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_NEEDS_REAUTH,
]);

const START_SKIP_CODES: ReadonlySet<string> = new Set(Object.values(CHANNEL_ACCOUNT_ERROR));

/** 宿主是否报了至少一个账号「这次没跑起来」（状态条据此把没在跑的连接器说成「启动失败」）。 */
export function startBlocked(accountCodes: ReadonlyMap<string, string> | undefined): boolean {
  return [...(accountCodes?.values() ?? [])].some((code) => START_SKIP_CODES.has(code));
}

/** 是否算进「N 个要处理」：要处理、未配置完、登录失效、连不上；待放行、停用、暂停不算。 */
export function needsAction(health: AccountHealth): boolean {
  return (
    health.tag === "attention" ||
    health.tag === "setup" ||
    health.tag === "expired" ||
    health.tag === "unreachable"
  );
}

export interface AccountHealthContext {
  config: ChannelConfig;
  secretPresence: Readonly<Record<string, boolean>>;
  /** 键为 `accountInboundKey(provider, account_id)`。 */
  accountCodes?: ReadonlyMap<string, string>;
  pending?: readonly PendingPeer[];
  /** 连接器整体状态（`useConnectorStatus`）：没带账号的降级帧只落在这里。 */
  connector?: ConnectorStatus | null;
}

export function healthOf(
  account: ConnectorAccountConfig,
  { config, secretPresence, accountCodes, pending, connector }: AccountHealthContext,
): AccountHealth {
  return accountHealth({
    account,
    masterEnabled: config.enabled ?? false,
    secretPresent: secretPresence[account.account_id],
    code: accountCodes?.get(accountInboundKey(account.provider, account.account_id)),
    connector: connectorIssueFor(account.provider, connector, accountCodes),
    pending: (pending ?? []).filter(
      (peer) => peer.provider === account.provider && peer.account_id === account.account_id,
    ).length,
  });
}

/** 状态条上的「N 个账号要处理」。 */
export function attentionCount(context: AccountHealthContext): number {
  return (context.config.accounts ?? []).filter((account) =>
    needsAction(healthOf(account, context)),
  ).length;
}
