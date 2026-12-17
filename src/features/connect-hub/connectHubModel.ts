/**
 * 连接与账号中心总览页的纯逻辑：平台卡怎么分类、能力怎么归组、各用途用的是谁。
 *
 * 数据来自宿主的 `connect_hub_overview`（代码托管账号、任务同步里的凭据、各用途的指向）。
 * IM 渠道的账号宿主不在这里给，从远端控制的状态仓库取，按渠道归到对应的平台卡下；
 * 它们的身份标识与宿主一致：`channel:<渠道>:<账号>`。
 */
import type {
  ConnectBinding,
  ConnectCapability,
  ConnectCapabilityKind,
  ConnectCapabilityState,
  ConnectCategory,
  ConnectIdentity,
  ConnectIdentitySource,
  ConnectPlatformId,
  ConnectPlatformView,
  ConnectorAccountConfig,
} from "../../generated/commands";
import type { StatusTagTone } from "../../shared/ui/StatusTag";
import { OFFERED_CHANNELS, type ChannelKind } from "../remote-control/channelCatalog";

/** 总览页用到的语言包命名空间：中心自己的词条在 settings，平台名和渠道状态沿用原处的。 */
export const HUB_I18N_NAMESPACES = ["settings", "kb", "pages", "workspace"] as const;

/** 总览页的三段，按展示顺序。 */
export const HUB_CATEGORIES: readonly ConnectCategory[] = ["forge", "tracker", "im"];

/** 飞书项目的插件凭据。 */
export const PLUGIN_CREDENTIAL_SOURCE: ConnectIdentitySource = "plugin_credential";

const CHANNEL_IDENTITY_PREFIX = "channel";
const IDENTITY_ID_SEPARATOR = ":";

/** 中心里的 IM 平台对应远端控制的哪个渠道（取值相同，这张表只为把类型对上）。 */
const IM_CHANNEL_KINDS: Partial<Record<ConnectPlatformId, ChannelKind>> = {
  lark: "lark",
  dingtalk: "dingtalk",
  wecom: "wecom",
  slack: "slack",
  discord: "discord",
  telegram: "telegram",
  qq: "qq",
};

export function channelKindOf(platform: ConnectPlatformId): ChannelKind | null {
  return IM_CHANNEL_KINDS[platform] ?? null;
}

/** 远端控制提供接入、且已有连接器的渠道（与添加渠道向导第 1 步同一条件）。 */
export function channelOffered(kind: ChannelKind): boolean {
  return OFFERED_CHANNELS.some((entry) => entry.kind === kind && entry.provider !== null);
}

/** 已有平台名文案的沿用原处（带命名空间），没有的才在中心自己的词条里。 */
const PLATFORM_NAME_KEYS: Record<ConnectPlatformId, string> = {
  github: "settings:forge.platform.github",
  gitlab: "settings:forge.platform.gitlab",
  gitee: "settings:forge.platform.gitee",
  feishu_project: "pages:issues.sync.platform.feishu_project",
  linear: "settings:connectHub.platform.linear",
  lark: "kb:channel.flow.lark.name",
  dingtalk: "kb:channel.flow.dingtalk.name",
  wecom: "kb:channel.flow.wecom.name",
  slack: "kb:channel.flow.slack.name",
  discord: "kb:channel.flow.discord.name",
  telegram: "kb:channel.flow.telegram.name",
  qq: "kb:channel.flow.qq.name",
};

export function platformNameKey(platform: ConnectPlatformId): string {
  return PLATFORM_NAME_KEYS[platform];
}

/**
 * 飞书有两套互不相干的凭据，分在两张卡上：消息机器人（应用凭据，「IM 与远端控制」里的飞书）和
 * 飞书项目（插件凭据，「任务与项目」里）。两张卡各写一句指向对方，免得用户以为连了一处另一处也通；
 * 「派任务进来」不是第三套登录，是消息机器人的一个用途，列在飞书卡的用途里。
 */
const PLATFORM_NOTE_KEYS: Partial<Record<ConnectPlatformId, string>> = {
  lark: "connectHub.note.lark",
  feishu_project: "connectHub.note.feishu_project",
};

export function platformNoteKey(platform: ConnectPlatformId): string | null {
  return PLATFORM_NOTE_KEYS[platform] ?? null;
}

/** 渠道账号在平台卡里是什么身份（只有飞书要写明：它旁边还有飞书项目的插件凭据）。 */
const CHANNEL_ROLE_KEYS: Partial<Record<ConnectPlatformId, string>> = {
  lark: "connectHub.role.larkBot",
};

export function channelRoleKey(platform: ConnectPlatformId): string | null {
  return CHANNEL_ROLE_KEYS[platform] ?? null;
}

/** IM 渠道账号在中心里的身份标识，与宿主绑定里的 `identityId` 同一写法。 */
export function channelIdentityId(provider: string, accountId: string): string {
  return [CHANNEL_IDENTITY_PREFIX, provider, accountId].join(IDENTITY_ID_SEPARATOR);
}

/** 这个平台在远端控制里的全部账号（含停用的），保持配置里的顺序。 */
export function channelAccounts(
  platform: ConnectPlatformId,
  accounts: readonly ConnectorAccountConfig[],
): ConnectorAccountConfig[] {
  const kind = channelKindOf(platform);
  if (!kind) return [];
  return accounts.filter((account) => account.provider === kind);
}

/**
 * 平台卡的大状态：
 * - `unsupported`：目录里的能力都还没有适配器，整张卡标「暂不支持」，不给添加入口；
 * - `unavailable`：当前版本不提供（飞书项目只在团队版）；
 * - `ready`：可以连接。
 */
export type PlatformStanding = "unsupported" | "unavailable" | "ready";

export function platformStanding(view: ConnectPlatformView): PlatformStanding {
  if (!view.capabilities.some((capability) => capability.supported)) return "unsupported";
  if (!view.available) return "unavailable";
  return "ready";
}

/** 目录里的能力分成「连接后可用」和「暂不支持」两组（没有身份的平台卡用）。 */
export function catalogKinds(view: ConnectPlatformView): {
  supported: ConnectCapabilityKind[];
  planned: ConnectCapabilityKind[];
} {
  return {
    supported: view.capabilities.filter((c) => c.supported).map((c) => c.kind),
    planned: view.capabilities.filter((c) => !c.supported).map((c) => c.kind),
  };
}

export interface CapabilityGroup {
  state: ConnectCapabilityState;
  kinds: ConnectCapabilityKind[];
}

/** 展示顺序：要处理的在前，可用的居中，暂不支持的放最后。 */
const STATE_ORDER: readonly ConnectCapabilityState[] = [
  "needs_reauth",
  "missing_scope",
  "not_configured",
  "unverified",
  "available",
  "unsupported",
];

/** 一个身份的能力按状态归组，同一状态的写在一行里。 */
export function capabilityGroups(capabilities: readonly ConnectCapability[]): CapabilityGroup[] {
  return STATE_ORDER.map((state) => ({
    state,
    kinds: capabilities.filter((c) => c.state === state).map((c) => c.kind),
  })).filter((group) => group.kinds.length > 0);
}

const STATE_TONES: Record<ConnectCapabilityState, StatusTagTone> = {
  available: "ok",
  unverified: "wait",
  missing_scope: "wait",
  needs_reauth: "bad",
  not_configured: "wait",
  unsupported: "off",
};

export function capabilityTone(state: ConnectCapabilityState): StatusTagTone {
  return STATE_TONES[state];
}

/**
 * 要显示的用途：配置过（有目标或已启用）的总是显示；还没配置的，只有平台上已经有身份时才显示
 * 一行「未设置」——没连过的平台不必列一排空行。
 */
export function visibleBindings(view: ConnectPlatformView, hasIdentity: boolean): ConnectBinding[] {
  return view.bindings.filter(
    (binding) => hasIdentity || binding.enabled || binding.targets.length > 0,
  );
}

/** 用途用的是谁。GitHub 的任务侧只认代码托管账号，没有可用账号时就是 `none`。 */
export type BindingUser = { kind: "none" } | { kind: "named"; name: string };

/** 把绑定里的身份标识换成能显示的名字；身份已不在列表里时按没有处理。 */
export function bindingUser(
  binding: ConnectBinding,
  identities: readonly ConnectIdentity[],
  accounts: readonly ConnectorAccountConfig[],
): BindingUser {
  const id = binding.identityId;
  if (!id) return { kind: "none" };
  const identity = identities.find((item) => item.id === id);
  if (identity) {
    return identity.displayName ? { kind: "named", name: identity.displayName } : { kind: "none" };
  }
  const account = accounts.find((item) => channelIdentityId(item.provider, item.account_id) === id);
  return account ? { kind: "named", name: account.account_id } : { kind: "none" };
}

/** 一行里最多列几个目标，其余折成「等 N 个」。 */
export const BINDING_TARGETS_SHOWN = 3;

export function targetsSummary(targets: readonly string[]): { shown: string[]; more: number } {
  return {
    shown: targets.slice(0, BINDING_TARGETS_SHOWN),
    more: Math.max(0, targets.length - BINDING_TARGETS_SHOWN),
  };
}
