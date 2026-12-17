import { Send } from "../../shared/ui/icons";
import dingtalkRaw from "../../assets/oa&chat/dingding.svg?raw";
import discordRaw from "../../assets/oa&chat/discord.svg?raw";
import larkRaw from "../../assets/oa&chat/feishu.svg?raw";
import qqRaw from "../../assets/oa&chat/qq.svg?raw";
import slackRaw from "../../assets/oa&chat/slack.svg?raw";
import wechatRaw from "../../assets/oa&chat/wechat.svg?raw";
import wecomRaw from "../../assets/oa&chat/wecom.svg?raw";
import webhookRaw from "../../assets/oa&chat/webhook.svg?raw";
import type { ChannelKind } from "./channelCatalog";

/**
 * 渠道产品标识，单色（「雾」设计语言：渠道图标只用当前文字色，跟着主题走，暗色下不会是一团黑）。
 *
 * 品牌 svg 原本是多色的；这里内联并把所有 `fill` 改成 `currentColor`，多色图变成剪影。
 * `telegrem.svg` 自带 `<style>` 和 `.st0` 这类通用类名，注进文档会与别处样式撞名，
 * 所以 Telegram 用 lucide 的纸飞机字形代替。
 */
const BRAND_RAW: Partial<Record<ChannelKind, string>> = {
  lark: larkRaw,
  dingtalk: dingtalkRaw,
  slack: slackRaw,
  wechat: wechatRaw,
  qq: qqRaw,
  wecom: wecomRaw,
  discord: discordRaw,
  webhook: webhookRaw,
};

const glyphCache = new Map<string, string>();

export function ChannelBrandIcon({ kind, size = 16 }: { kind: ChannelKind; size?: number }) {
  const raw = BRAND_RAW[kind];
  if (!raw) {
    return <Send aria-hidden size={size} className="shrink-0" />;
  }
  return (
    <span
      aria-hidden
      data-brand={kind}
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: monochromeGlyph(kind, raw, size) }}
    />
  );
}

/** 所有 `fill="…"`（含 webhook 的空值）改成 `currentColor`，根节点的宽高换成目标尺寸。 */
export function monochromeGlyph(kind: string, raw: string, size: number): string {
  const key = `${kind}:${size}`;
  const cached = glyphCache.get(key);
  if (cached) return cached;
  const glyph = raw
    .replace(/<\?xml[^>]*>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/fill="[^"]*"/g, 'fill="currentColor"')
    .replace(/<svg\b([^>]*)>/, (_match, attrs: string) => {
      const rest = attrs.replace(/\s(width|height|fill)="[^"]*"/g, "");
      return `<svg${rest} width="${size}" height="${size}" fill="currentColor">`;
    });
  glyphCache.set(key, glyph);
  return glyph;
}
