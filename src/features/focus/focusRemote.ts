/**
 * 专注模式的远程投送：设定、远端命令与确认码（纯函数）。
 *
 * 绑定一个已放行的渠道会话后，那个会话里「认的发送人」发来的话进入这条专注对话，每轮结论、
 * 终端报错提醒与高危命令待确认推回去。远端靠一次性确认码批准高危命令（5 分钟有效、用一次
 * 作废）。运行时状态见 `focusRemoteStore`，转接见 `focusRemoteRelay`。
 */
import type { TFunction } from "i18next";

export interface FocusRemoteSenderRef {
  id: string;
  name?: string;
}

export interface FocusRemoteConfig {
  enabled: boolean;
  provider: string;
  accountId: string;
  peerId: string;
  /** 选会话时放行名单里的备注名，给专注栏和来话标题用。 */
  peerLabel?: string;
  /** 只认这些发送人；关掉时会话里谁说话都认。 */
  sendersOnly: boolean;
  senders: FocusRemoteSenderRef[];
}

export const DEFAULT_REMOTE_CONFIG: FocusRemoteConfig = {
  enabled: false,
  provider: "",
  accountId: "",
  peerId: "",
  sendersOnly: true,
  senders: [],
};

/** 与宿主 `focus_relay::MAX_SENDERS` 一致。 */
export const MAX_REMOTE_SENDERS = 32;
export const CONFIRM_CODE_TTL_MS = 5 * 60 * 1000;
/** 推到手机上的命令最多这么长，再长的看桌面端。 */
export const REMOTE_COMMAND_PREVIEW_CHARS = 300;

const COMMAND_PREFIXES = ["!", "！"];

export type RemoteCommand =
  | { kind: "status" }
  | { kind: "stop" }
  | { kind: "confirm"; code: string }
  | { kind: "reject"; code: string }
  | { kind: "unknown" };

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function parseRemoteConfig(raw: unknown): FocusRemoteConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const senders = Array.isArray(value.senders)
    ? value.senders
        .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object")
        .map((s) => ({ id: str(s.id), ...(str(s.name) ? { name: str(s.name) } : {}) }))
        .filter((s) => s.id !== "")
        .slice(0, MAX_REMOTE_SENDERS)
    : [];
  return {
    enabled: value.enabled === true,
    provider: str(value.provider),
    accountId: str(value.accountId),
    peerId: str(value.peerId),
    ...(str(value.peerLabel) ? { peerLabel: str(value.peerLabel) } : {}),
    sendersOnly: value.sendersOnly !== false,
    senders,
  };
}

/** 开着远程投送却还缺东西时，缺的是什么；没开或齐了返回 `null`。 */
export function remoteBlocker(config?: FocusRemoteConfig): "peer" | "senders" | null {
  if (!config?.enabled) return null;
  if (!config.provider || !config.accountId || !config.peerId) return "peer";
  if (config.sendersOnly && config.senders.length === 0) return "senders";
  return null;
}

export function remoteActive(config?: FocusRemoteConfig): config is FocusRemoteConfig {
  return Boolean(config?.enabled) && remoteBlocker(config) === null;
}

/** 绑定时交给宿主的名单；关了「只认发送人」就是空名单（都认）。 */
export function bindSenderIds(config: FocusRemoteConfig): string[] {
  return config.sendersOnly ? config.senders.map((s) => s.id) : [];
}

export function addSender(
  senders: FocusRemoteSenderRef[],
  sender: FocusRemoteSenderRef,
): FocusRemoteSenderRef[] {
  if (senders.some((s) => s.id === sender.id) || senders.length >= MAX_REMOTE_SENDERS) {
    return senders;
  }
  return [...senders, sender.name ? { id: sender.id, name: sender.name } : { id: sender.id }];
}

export function providerName(provider: string, t: TFunction): string {
  return t(`channel.providerName.${provider}`, { ns: "kb", defaultValue: provider });
}

/** 「钉钉 · 运维值班群」。 */
export function remoteTitle(config: FocusRemoteConfig, t: TFunction): string {
  return `${providerName(config.provider, t)} · ${config.peerLabel || config.peerId}`;
}

/** 没昵称时用 id 尾巴，够分辨又不把整串 id 摆出来。 */
export function senderLabel(sender: FocusRemoteSenderRef): string {
  return sender.name || `…${sender.id.slice(-6)}`;
}

export function parseRemoteCommand(text: string): RemoteCommand | null {
  const trimmed = text.trim();
  const prefix = COMMAND_PREFIXES.find((p) => trimmed.startsWith(p));
  if (!prefix) return null;
  const [verb = "", arg = ""] = trimmed.slice(prefix.length).trim().split(/\s+/);
  switch (verb.toLowerCase()) {
    case "状态":
    case "狀態":
    case "status":
      return { kind: "status" };
    case "结束专注":
    case "結束專注":
    case "stop":
      return { kind: "stop" };
    case "确认":
    case "確認":
    case "confirm":
      return { kind: "confirm", code: arg };
    case "拒绝":
    case "拒絕":
    case "reject":
      return { kind: "reject", code: arg };
    default:
      return { kind: "unknown" };
  }
}

function randomDigits(): string {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return String(value[0] % 10_000).padStart(4, "0");
}

/** 4 位确认码，不与还有效的撞。 */
export function newConfirmCode(taken: ReadonlySet<string>, random = randomDigits): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = random();
    if (!taken.has(code)) return code;
  }
  return random();
}

/** 确认卡上要推到手机的命令文本。 */
export function approvalCommandText(toolInput: Record<string, unknown>): string {
  const text = str(toolInput.command) || str(toolInput.input);
  const oneLine = text.trim();
  return oneLine.length > REMOTE_COMMAND_PREVIEW_CHARS
    ? `${oneLine.slice(0, REMOTE_COMMAND_PREVIEW_CHARS)}…`
    : oneLine;
}
