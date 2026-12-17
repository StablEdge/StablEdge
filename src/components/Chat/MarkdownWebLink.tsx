import { useContext, type ReactNode } from "react";
import { logger } from "../../platform/log";
import { openChatUrl, wantsDirectOpen } from "../../features/chat-peek/openFromChat";
import { OpenLinkMenu } from "./OpenLinkMenu";
import { siteName, siteOrigin } from "./siteFavicon";
import { SiteLinkBadge } from "../../features/chat/surface/LinkIconBadge";
import { BARE_WEB_URL_RE } from "../../features/chat/markdown-links/constants";
import { LiveMarkdownBlockContext } from "../../features/chat/markdown-links/liveMarkdownBlock";

function plainText(children: ReactNode): string | null {
  if (typeof children === "string") return children;
  if (Array.isArray(children) && children.every((child) => typeof child === "string")) {
    return children.join("");
  }
  return null;
}

/**
 * 对话回复里的网址：站点图标（取不到用地球）+ 名称，右侧 ↗ 选内置 / 系统浏览器。
 * 裸网址显示站点名，带标题的链接显示标题；完整网址放在悬停提示里。
 * 点击走临时预览窗 / 内置浏览器标签，Ctrl / ⌘ + 点击交给系统浏览器。
 * `variant="code"`（行内代码里的网址）原样显示代码文字（含端口），不换成站点名。
 */
export function MarkdownWebLink({
  href,
  children,
  anchorProps,
  variant = "link",
}: {
  href: string;
  children: ReactNode;
  anchorProps?: Record<string, unknown>;
  variant?: "code" | "link";
}) {
  const live = useContext(LiveMarkdownBlockContext);
  const origin = siteOrigin(href);
  if (!origin) return null;
  const text = plainText(children)?.trim();
  const label =
    variant === "code" ? (
      <code>{children}</code>
    ) : !text || BARE_WEB_URL_RE.test(text) ? (
      siteName(href)
    ) : (
      children
    );
  return (
    <span className="group/web inline-flex max-w-full items-baseline gap-1 align-baseline">
      <a
        {...anchorProps}
        href={href}
        data-testid="chat-web-link"
        title={href}
        onClick={(e) => {
          e.preventDefault();
          openChatUrl(href, { direct: wantsDirectOpen(e) }).catch((err: unknown) => {
            logger.warn("[web-link] 打开网址失败", href, err);
            window.open(href, "_blank");
          });
        }}
        className="inline-flex min-w-0 cursor-pointer items-baseline gap-1 break-all text-brand-500 no-underline hover:underline"
      >
        <SiteLinkBadge origin={origin} deferFetch={live} />
        <span className="min-w-0">{label}</span>
      </a>
      <span className="self-center">
        <OpenLinkMenu href={href} />
      </span>
    </span>
  );
}
