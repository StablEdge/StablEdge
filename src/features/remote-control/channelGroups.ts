import type { ChannelKind } from "./channelCatalog";

/**
 * 添加渠道向导的分组（用户 11-07 定）：不再分「国内 / 海外」，而是按界面语言分「常用 / 更多」。
 *
 * 简体中文界面：常用 = 飞书、钉钉、企业微信、微信、QQ；更多 = Slack、Telegram、Discord。
 * 其它所有语言（含繁体中文）反过来。「通用」（Webhook）始终排在最后；「规划中」由向导单独追加。
 */
export type ChannelGroupId = "common" | "more" | "general";

export interface ChannelGroup {
  id: ChannelGroupId;
  kinds: ChannelKind[];
}

const CN_CHANNELS: readonly ChannelKind[] = ["lark", "dingtalk", "wecom", "wechat", "qq"];
const GLOBAL_CHANNELS: readonly ChannelKind[] = ["slack", "telegram", "discord"];
const GENERAL_CHANNELS: readonly ChannelKind[] = ["webhook"];

/**
 * 是否按简体中文处理：`zh-CN`、`zh-Hans*`、`zh-SG`，以及不带地区的 `zh`（项目里 `zh` 的
 * 缺省就是简体，`DEFAULT_LOCALE` 也是 zh-CN）。`zh-TW` / `zh-HK` / `zh-MO` / `zh-Hant*` 算繁体。
 * 大小写与 `_` 分隔都容忍。
 */
export function isSimplifiedChinese(locale: string | null | undefined): boolean {
  const parts = (locale ?? "").toLowerCase().replace(/_/g, "-").split("-");
  if (parts[0] !== "zh") return false;
  const rest = parts.slice(1);
  if (rest.includes("hant")) return false;
  if (rest.includes("hans")) return true;
  return !rest.some((part) => part === "tw" || part === "hk" || part === "mo");
}

export function channelGroupsFor(locale: string | null | undefined): ChannelGroup[] {
  const simplified = isSimplifiedChinese(locale);
  return [
    { id: "common", kinds: [...(simplified ? CN_CHANNELS : GLOBAL_CHANNELS)] },
    { id: "more", kinds: [...(simplified ? GLOBAL_CHANNELS : CN_CHANNELS)] },
    { id: "general", kinds: [...GENERAL_CHANNELS] },
  ];
}
