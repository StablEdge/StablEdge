import { CHANNEL_CATALOG, type ChannelKind } from "./channelCatalog";

/**
 * 渠道对话 id 的前缀约定。
 *
 * 真源在宿主 `channel::runner::thread_prefix`：`channel-<provider>-<digest>`。
 * provider 编在 id 里正是为了让这里能读回来——digest 是不可逆的匿名摘要，光看它
 * 分不出飞书还是 Telegram。两侧必须同时改。
 */
const CHANNEL_THREAD_PREFIX = "channel-";

/** 是否远端渠道（IM / 微信等）进来的对话；认不出 provider 的也算。 */
export function isChannelThreadId(threadId: string): boolean {
  return threadId.startsWith(CHANNEL_THREAD_PREFIX);
}

/** 这条对话来自哪个远端渠道；不是渠道对话时返回 `null`。 */
export function channelKindFromThreadId(threadId: string): ChannelKind | null {
  if (!threadId.startsWith(CHANNEL_THREAD_PREFIX)) return null;
  const rest = threadId.slice(CHANNEL_THREAD_PREFIX.length);
  return (
    CHANNEL_CATALOG.find((entry) => entry.provider && rest.startsWith(`${entry.provider}-`))
      ?.kind ?? null
  );
}
