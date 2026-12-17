import type { ReactNode } from "react";
import { Globe } from "../../../shared/ui/icons";
import { isWebUrl } from "../../../features/chat-peek/openFromChat";
import { TOOL_ICON_SIZE_SMALL, TOOL_NAME_WEB_SEARCH } from "../constants";
import { OpenLinkMenu } from "../OpenLinkMenu";
import { siteOrigin } from "../siteFavicon";
import { SiteLinkBadge } from "../../../features/chat/surface/LinkIconBadge";
import { useCardContextMenu } from "./CardOpenMenu";
import {
  buildFetchPageSummary,
  buildWebSearchSummary,
  CollapsibleToolCallGroup,
  CompactToolCallCard,
  fetchPageUrl,
  type CompactToolCallResult,
  type ToolCallStatus,
} from "./ToolCallCards";
import { getToolStatus } from "./toolCallLabels";

export const WEB_PAGE_MENU_TEST_ID = "web-page-open-menu";

type WebResearchCall = {
  toolCallId: string;
  toolName: string;
  input: string;
  output?: string;
  failed?: boolean;
  executed?: boolean;
};

/**
 * 读取网页的紧凑行：行尾 ↗ 与右键弹同一份网址菜单（内置 / 系统浏览器、复制链接）。
 * 网址不是 http(s) 时退回普通紧凑行。
 */
export function WebPageCompactCard({
  url,
  ...card
}: {
  url: string;
  icon?: ReactNode;
  label?: string;
  detail?: string;
  status: ToolCallStatus;
  result?: CompactToolCallResult;
}) {
  const linkable = isWebUrl(url);
  const origin = linkable ? siteOrigin(url) : null;
  const contextMenu = useCardContextMenu(linkable);
  return (
    <CompactToolCallCard
      {...card}
      detailIcon={origin ? <SiteLinkBadge origin={origin} /> : undefined}
      onContextMenu={contextMenu.onContextMenu}
      trailing={
        linkable ? (
          <OpenLinkMenu
            href={url}
            testId={WEB_PAGE_MENU_TEST_ID}
            contextAnchor={contextMenu.anchor}
            onContextClose={contextMenu.close}
          />
        ) : undefined
      }
    />
  );
}

/** 连续的同名联网检索调用（web_search / fetch_page）：单条直出，多条收进「联网调研」组。 */
export function WebResearchGroup({
  group,
  groupTitle,
  toolLabel,
  turnEnded = false,
}: {
  group: WebResearchCall[];
  groupTitle: string;
  toolLabel: (toolName: string) => string;
  /** 所在轮次已结束：没有结果的调用显示「已中断」。 */
  turnEnded?: boolean;
}) {
  const isSearch = group[0]?.toolName === TOOL_NAME_WEB_SEARCH;
  const grouped = group.length > 1;
  const items = group.map((item) => {
    const card = {
      icon: grouped ? undefined : <Globe size={TOOL_ICON_SIZE_SMALL} />,
      label: grouped ? undefined : toolLabel(item.toolName),
      status: getToolStatus(item.output, item.failed, turnEnded, item.executed),
      result: item,
    };
    if (isSearch) {
      return (
        <CompactToolCallCard
          key={item.toolCallId}
          {...card}
          detail={buildWebSearchSummary(item.input, item.output)}
        />
      );
    }
    return (
      <WebPageCompactCard
        key={item.toolCallId}
        {...card}
        url={fetchPageUrl(item.input, item.output)}
        detail={buildFetchPageSummary(item.input, item.output)}
      />
    );
  });
  if (!grouped) return <>{items}</>;
  return <CollapsibleToolCallGroup title={groupTitle}>{items}</CollapsibleToolCallGroup>;
}
