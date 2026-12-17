import type { ConnectorAccountConfig, ConnectorProvider } from "../../generated/commands";

/**
 * 渠道目录：每个聊天软件一套接入流程、一个官方入口、一个品牌标识。
 *
 * `provider` 为 `null` 表示**适配器还没写**：即使它出现在向导里，也不给建账号入口——
 * 给了也连不上，只会变成一条查不出原因的"启动失败"。
 *
 * 所有渠道都由连接器主动拨出去（长轮询或长连接），这才是一台笔记本能当机器人用的前提。
 * 企业微信走「智能机器人 → API 模式 → 长连接」，不需要公网回调地址。
 *
 * 「目录里有」不等于「向导里给」：对外提供哪些渠道由 [`OFFERED_CHANNELS`] 决定，见
 * [`HIDDEN_CHANNEL_KINDS`] 的说明。
 *
 * 个人微信（`wechat`）与企业微信（`wecom`）是两个渠道，不是一个渠道的两种登录：前者
 * 走腾讯 ClawBot 的 iLink 协议、扫码授权，后者走企业微信智能机器人的 Bot ID 与 Secret。
 *
 * 这里只放数据：品牌标识组件在 `ChannelBrandIcon.tsx`。组件与常量同文件导出会让
 * Fast Refresh 判定 `export is incompatible`，改一次目录就整页重载。
 */
export type ChannelKind =
  | "telegram"
  | "lark"
  | "dingtalk"
  | "slack"
  | "wechat"
  | "discord"
  | "qq"
  | "wecom"
  | "webhook";

/**
 * 一个渠道能怎么对话。
 *
 * - `both`：允许被动——对方发消息 Agent 就回，Agent 和任务也能随时主动发。
 * - `replyOnly`：需先对话——发消息要带对方发来的消息里的会话凭据（微信的 `context_token`），
 *   对方没说过话就发不出去；凭据只在内存里，连接器或桌面端重启后要等对方再发一条。
 * - `sendOnly`：仅限主动——只有出站，对方回的收不到（Webhook）。
 */
export type ChannelDirection = "both" | "replyOnly" | "sendOnly";

export interface ChannelEntry {
  kind: ChannelKind;
  /** 已实现的 wire provider；`null` = 适配器待接入。 */
  provider: ConnectorProvider | null;
  /** 对话方式，界面上的说明由它决定，见 [`directionKeys`]。 */
  direction: ChannelDirection;
  /**
   * 能把机器人拉进群里用（群里 @ 它就回）。`false` = 只能一对一：会话就是「和谁对话」，
   * 不提供添加会话。组件只读这个字段，不按渠道名判断。
   *
   * TODO(0.4.6 2026-11-03): 渠道能力改由宿主 `provider_caps` 声明、经 codegen 下发后废弃这个字段。
   */
  groupChat: boolean;
  /** 官方入口：申请机器人 / 开放平台后台。 */
  officialUrl: string;
  /** 该渠道流程的步骤条数，对应 `channel.flow.<kind>.stepN` 词条。 */
  steps: number;
  /**
   * 接入方式是扫码，不是填 AppKey/AppSecret。
   *
   * 这两条路在向导里是**不同的界面**：扫码没有可填的字段，凭据由服务端在扫码确认时下发，
   * 账号 id 也是那时才知道的。用一个布尔量而不是判 `kind === "wechat"`，是为了让"为什么
   * 这一屏长得不一样"留在数据里。
   */
  qrLogin?: boolean;
  /**
   * 会话 ID 在聊天软件里看得到、可以直接粘贴放行（飞书：机器人对话 → 设置 → 底部会话 ID）。
   *
   * 只给出站按会话 ID 直投的渠道开：微信回复要带入站消息给的会话句柄，手填 ID 也发不出去，
   * 仍然只能走"先发一条再放行"。`pattern` 挡住粘错字段（如把机器人名或 open_id 贴进来）。
   */
  manualPeer?: { pattern: RegExp };
  /**
   * 向导里给出可选的出站代理输入框（`proxy_url`）。
   *
   * 只给在国内网络下通常直连不上的海外渠道开：飞书、钉钉不需要，放个输入框只会让人以为必须填。
   */
  proxyField?: boolean;
  /**
   * 凭据是一个地址（Webhook 接收地址），不是 token：明文显示、整行可读，并按地址格式预检，
   * 见 `channelSecret.ts`。组件只读这个字段，不按渠道名判断。
   */
  secretIsUrl?: boolean;
  /**
   * 新建账号时随渠道而定的默认字段，向导原样展开，不必知道哪个渠道要什么。
   *
   * 谁都能搜到、加到的机器人（QQ）默认手动放行：自动放行意味着陌生人发一条消息就能
   * 让这台机器跑一轮 agent。用户仍可在账号详情里改。缺省即宿主默认（自动）。
   */
  newAccount?: Pick<ConnectorAccountConfig, "peer_approval">;
}

export const CHANNEL_CATALOG: readonly ChannelEntry[] = [
  {
    kind: "telegram",
    provider: "telegram",
    direction: "both",
    groupChat: true,
    officialUrl: "https://t.me/BotFather",
    steps: 5,
  },
  {
    kind: "lark",
    provider: "lark",
    direction: "both",
    groupChat: true,
    officialUrl: "https://open.feishu.cn/app",
    steps: 5,
    manualPeer: { pattern: /^oc_[0-9a-zA-Z]+$/ },
  },
  {
    kind: "dingtalk",
    provider: "dingtalk",
    direction: "both",
    groupChat: true,
    officialUrl: "https://open-dev.dingtalk.com/",
    steps: 5,
  },
  {
    kind: "slack",
    provider: "slack",
    direction: "both",
    groupChat: true,
    officialUrl: "https://api.slack.com/apps",
    steps: 5,
    proxyField: true,
  },
  {
    kind: "wechat",
    provider: "wechat",
    direction: "replyOnly",
    groupChat: false,
    officialUrl: "https://weixin.qq.com/",
    steps: 4,
    qrLogin: true,
  },
  {
    kind: "discord",
    provider: "discord",
    direction: "both",
    groupChat: true,
    officialUrl: "https://discord.com/developers/applications",
    steps: 5,
    proxyField: true,
  },
  {
    kind: "qq",
    provider: "qq",
    direction: "both",
    groupChat: true,
    officialUrl: "https://q.qq.com/qqbot/openclaw/login.html",
    steps: 5,
    newAccount: { peer_approval: "manual" },
  },
  {
    kind: "wecom",
    provider: "wecom",
    direction: "both",
    groupChat: true,
    officialUrl: "https://work.weixin.qq.com/wework_admin/frame",
    steps: 5,
  },
  {
    kind: "webhook",
    provider: "webhook",
    direction: "sendOnly",
    groupChat: false,
    officialUrl: "",
    steps: 3,
    secretIsUrl: true,
  },
];

const DIRECTION_KEYS: Record<ChannelDirection, { label: string; hint: string }> = {
  both: { label: "channel.direction.passive", hint: "channel.direction.passiveHint" },
  replyOnly: { label: "channel.direction.replyOnly", hint: "channel.direction.replyOnlyHint" },
  sendOnly: { label: "channel.direction.active", hint: "channel.direction.activeHint" },
};

/**
 * 对话方式的词条。
 *
 * 选渠道前就得让人知道：拿只能推送的 Webhook 去等对面提问，或者给一个从没说过话的微信
 * 排定时通知，接完了才发现消息永远进不来、发不出。
 */
export function directionKeys(entry: Pick<ChannelEntry, "direction">): {
  label: string;
  hint: string;
} {
  return DIRECTION_KEYS[entry.direction];
}

/**
 * 不等对方先开口就能发：任务的远程投送、定时通知只能用这类渠道。
 *
 * 需先对话的渠道（微信）发消息要带对方最近一条消息给的会话凭据，任务按时触发时对方
 * 多半没说过话，选了也只会在运行时被拒。目录里查不到的 provider 不拦，由发送时报错。
 */
export function sendsWithoutConversation(provider: string): boolean {
  const entry = CHANNEL_CATALOG.find((item) => item.provider === provider);
  return entry?.direction !== "replyOnly";
}

/**
 * 这个 provider 能不能拉进群。目录里查不到的按「能」：不认识的渠道不应被界面收窄成一对一。
 */
export function supportsGroupChat(provider: string): boolean {
  const entry = CHANNEL_CATALOG.find((item) => item.provider === provider);
  return entry?.groupChat ?? true;
}

/** 渠道能聊的范围：群和私聊 / 只能一对一 / 只发不收。由 `groupChat` 与 `direction` 推出，不按渠道名判断。 */
export type ChatScope = "group" | "dmOnly" | "sendOnly";

const CHAT_SCOPE_KEYS: Record<ChatScope, string> = {
  group: "channel.chatScope.group",
  dmOnly: "channel.chatScope.dmOnly",
  sendOnly: "channel.chatScope.sendOnly",
};

type ScopeEntry = Pick<ChannelEntry, "direction" | "groupChat"> | undefined;

/** 目录里查不到的按「群和私聊」，与 [`supportsGroupChat`] 同一口径。 */
export function chatScope(entry: ScopeEntry): ChatScope {
  if (entry?.direction === "sendOnly") return "sendOnly";
  return entry?.groupChat === false ? "dmOnly" : "group";
}

export function chatScopeKey(entry: ScopeEntry): string {
  return CHAT_SCOPE_KEYS[chatScope(entry)];
}

/** 账号卡片与详情要不要标「只能一对一」。 */
export function isDmOnly(entry: ScopeEntry): boolean {
  return chatScope(entry) === "dmOnly";
}

/** 一对一的账号里「会话」改叫「和谁对话」：没有群可加，列的是放行过的人。 */
export function sessionsTitleKey(entry: ScopeEntry): string {
  return isDmOnly(entry)
    ? "channel.chatScope.dmSessionsTitle"
    : "channel.remoteControl.sessionsTitle";
}

export interface ChatScopeView {
  dmOnly: boolean;
  /** 「群和私聊 / 只能一对一 / 只发不收」的词条。 */
  labelKey: string;
  sessionsTitleKey: string;
}

/** 一次取齐界面要用的能力文案，行数吃紧的老组件只需引入这一个名字。 */
export function chatScopeView(entry: ScopeEntry): ChatScopeView {
  return {
    dmOnly: isDmOnly(entry),
    labelKey: chatScopeKey(entry),
    sessionsTitleKey: sessionsTitleKey(entry),
  };
}

/**
 * 暂不对外提供接入的渠道。
 *
 * 从 [`CHANNEL_CATALOG`] 里**删条目**是不行的：这份目录同时被已建账号用来反查图标与
 * 显示名（`RemoteControlAccountCard` / `RemoteControlAccountDetail`）以及渠道对话 id
 * 反查（`channelThreadId`）。删掉钉钉会让已接入的钉钉账号连同它的历史对话一起退化成
 * Webhook 的图标和名字——不是"隐藏了"，是显示错了。`channelThreadId.test.ts` 正是这
 * 条的门禁。
 *
 * 所以这里只摘掉"新建入口"，目录本身保持完整：已接入的照常工作与展示，只是向导里不
 * 再提供新建。想放出来时把 kind 从这里删掉即可。
 */
const HIDDEN_CHANNEL_KINDS: ReadonlySet<ChannelKind> = new Set<ChannelKind>([]);

/**
 * 接入向导里提供选择的渠道。
 *
 * 刻意不叫 `VISIBLE_CHANNELS`：被摘掉的渠道在界面上仍然可见（已接入账号的卡片、详情、
 * 对话图标都照常渲染），只是不再提供新建。这里的区分是"可否新接入"，不是"可否见到"。
 */
export const OFFERED_CHANNELS: readonly ChannelEntry[] = CHANNEL_CATALOG.filter(
  ({ kind }) => !HIDDEN_CHANNEL_KINDS.has(kind),
);
