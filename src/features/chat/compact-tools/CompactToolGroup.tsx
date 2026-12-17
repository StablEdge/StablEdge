/**
 * 紧凑工具行（读文件、搜索文件、记忆读取、对话检索、Office 读取）的一组渲染，由 ToolCallBlock 分派。
 *
 * 相邻的读文件与搜索文件合成同一个「勘阅」组（见 exploreGroup.ts），标题汇总读 / 搜次数；
 * 读搜混合的组里每行保留眼睛 / 放大镜图标，便于区分。
 */
import type { MouseEvent } from "react";
import { EyeOutlined } from "@ant-design/icons";
import { Search } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  TOOL_ICON_SIZE_SMALL,
  TOOL_INPUT_FIELD_PATH,
  TOOL_NAME_CONVERSATION,
  TOOL_NAME_READ,
  TOOL_NAME_TEXT_FILE,
  TOOL_STATUS_SUCCESS,
} from "../../../components/Chat/constants";
import { getToolDisplay } from "../../../components/Chat/chatCards/toolDisplay";
import {
  buildReadSummary,
  CollapsibleToolCallGroup,
  CompactToolCallCard,
  extractJsonString,
  isFailedToolStatus,
} from "../../../components/Chat/chatCards/ToolCallCards";
import {
  buildConversationSummary,
  getToolStatus,
  toolAction,
} from "../../../components/Chat/chatCards/toolCallLabels";
import { useToolLabel } from "../../../entities/tool-label";
import { resolveWorkspacePath, workspaceRootOf } from "../../../stores/workspacePath";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { wantsDirectOpen } from "../../chat-peek/openFromChat";
import { openWith } from "../../open-with/openWith";
import { FileLinkBadge } from "../surface/LinkIconBadge";
import * as memoryCard from "../memory-card";
import {
  CONVERSATION_ACTION_GET,
  CONVERSATION_ACTION_SEARCH,
  SEARCH_DETAIL_SEPARATOR,
  TEXT_FILE_ACTION_READ,
} from "./constants";
import { countFileExplore, fileExploreKind, FILE_EXPLORE_GROUP_KEY } from "./exploreGroup";
import {
  buildSearchSummary,
  hitCountText,
  parseSearchHits,
  searchDetailText,
  type SearchSummary,
} from "./searchSummary";

export type CompactToolCall = {
  toolCallId: string;
  toolName: string;
  input: string;
  output?: string;
  failed?: boolean;
  executed?: boolean;
};

const TOOL_CARD_OPEN_SOURCE = "toolCard" as const;

function openReadTarget(item: CompactToolCall, direct: boolean) {
  const summary = buildReadSummary(item.input, item.output);
  if (!summary.path) return;
  void openWith(
    { path: resolveWorkspacePath(summary.path), source: TOOL_CARD_OPEN_SOURCE, direct },
    { range: { start: summary.startLine, end: summary.endLine }, line: summary.startLine },
  );
}

function openSearchTarget(path: string, direct: boolean) {
  void openWith({ path: resolveWorkspacePath(path), source: TOOL_CARD_OPEN_SOURCE, direct });
}

/** 勘阅组标题：「勘阅 · 读取 N 个文件 · 搜索 M 次」，为 0 的段不写。 */
function useFileExploreTitle() {
  const { t } = useTranslation("chat");
  return (calls: readonly CompactToolCall[]) => {
    const { reads, searches } = countFileExplore(calls);
    return [
      t("tool.readGroup"),
      reads > 0 ? t("tool.readGroupReads", { count: reads }) : "",
      searches > 0 ? t("tool.readGroupSearches", { count: searches }) : "",
    ]
      .filter(Boolean)
      .join(SEARCH_DETAIL_SEPARATOR);
  };
}

/** 行尾命中数：「12 处 / 3 个文件」；只搜文件名时「3 个文件」。 */
function useSearchHitsText() {
  const { t } = useTranslation("chat");
  return (search: SearchSummary | null, output: string | undefined) => {
    const hits = search ? parseSearchHits(output, search.filesOnly) : null;
    if (!hits) return undefined;
    const files = hitCountText(hits.files, hits.truncated && hits.matches === null);
    if (hits.matches === null) return t("tool.search.fileHits", { files });
    return t("tool.search.hits", { matches: hitCountText(hits.matches, hits.truncated), files });
  };
}

type CompactToolRowProps = {
  item: CompactToolCall;
  /** 在折叠组里：不重复标签；只有读搜混合时保留图标区分。 */
  grouped: boolean;
  mixed: boolean;
  turnEnded: boolean;
};

function CompactToolRow({ item, grouped, mixed, turnEnded }: CompactToolRowProps) {
  const { t } = useTranslation("chat");
  const toolName = useToolLabel();
  const hitsText = useSearchHitsText();
  const workspaceRoot = useWorkspaceStore((s) => workspaceRootOf(s.state));
  const action = toolAction(item.input);
  const kind = fileExploreKind(item.toolName, item.input);
  const isConversation = item.toolName === TOOL_NAME_CONVERSATION;
  // 纯文本读取显示「文件名 Lx-y」并用眼睛图标；Office 读取只显示文件名、用工具自身图标。
  const isTextRead =
    item.toolName === TOOL_NAME_READ ||
    (item.toolName === TOOL_NAME_TEXT_FILE && action === TEXT_FILE_ACTION_READ);
  const isMemoryRead = memoryCard.isMemoryReadCall(item.toolName, item.input);
  const status = getToolStatus(item.output, item.failed, turnEnded, item.executed);
  const openable = !isFailedToolStatus(status);

  const readSummary = kind === "read" ? buildReadSummary(item.input, item.output) : null;
  const search =
    kind === "search" ? buildSearchSummary(item.input, extractJsonString, workspaceRoot) : null;
  const memoryTier = isMemoryRead ? memoryCard.resolveMemoryTier(item.input, item.output) : null;
  const filesOnlyLabel = t("tool.search.filesOnly");

  const icon =
    kind === "search" || (isConversation && action === CONVERSATION_ACTION_SEARCH) ? (
      <Search size={TOOL_ICON_SIZE_SMALL} />
    ) : isTextRead || (isConversation && action === CONVERSATION_ACTION_GET) ? (
      <EyeOutlined style={{ fontSize: TOOL_ICON_SIZE_SMALL }} />
    ) : (
      getToolDisplay(item.toolName).icon
    );

  let detail: string | undefined;
  let detailTitle: string | undefined;
  let detailIcon;
  let onClick: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  if (isConversation) {
    detail = buildConversationSummary(item.input, item.output);
  } else if (readSummary) {
    detail = isTextRead ? readSummary.label : readSummary.fileName;
    if (readSummary.path) {
      detailTitle = resolveWorkspacePath(readSummary.path);
      detailIcon = <FileLinkBadge path={readSummary.path} />;
      if (openable) onClick = (e) => openReadTarget(item, wantsDirectOpen(e));
    }
  } else if (isMemoryRead) {
    detail = memoryCard.memoryReadDetail(item.toolName, item.input, item.output);
  } else if (search) {
    detail = searchDetailText(search, filesOnlyLabel);
    const fullScope = search.scopePath ? resolveWorkspacePath(search.scopePath) : "";
    detailTitle = searchDetailText(search, filesOnlyLabel, fullScope);
    if (search.scopePath) {
      detailIcon = <FileLinkBadge path={search.scopePath} isDirectory={!search.targetIsFile} />;
      // 只有单个文件可以点开；目录不可点（文件夹图标只作提示）。
      if (openable && search.targetIsFile) {
        const path = search.scopePath;
        onClick = (e) => openSearchTarget(path, wantsDirectOpen(e));
      }
    }
  } else {
    detail = extractJsonString(item.input, TOOL_INPUT_FIELD_PATH);
  }

  return (
    <CompactToolCallCard
      icon={grouped && !mixed ? undefined : icon}
      label={grouped ? undefined : toolName(item.toolName, action)}
      detailIcon={detailIcon}
      badge={memoryTier ? <memoryCard.MemoryTierTag tier={memoryTier} /> : undefined}
      detail={detail}
      detailTitle={detailTitle}
      meta={status === TOOL_STATUS_SUCCESS ? hitsText(search, item.output) : undefined}
      status={status}
      result={item}
      onClick={onClick}
    />
  );
}

/** 一组相邻、分组键相同的紧凑调用（见 exploreGroup.ts 的 compactGroupKey）。 */
export function CompactToolGroup({
  group,
  groupKey,
  turnEnded = false,
}: {
  group: readonly CompactToolCall[];
  groupKey: string;
  /** 所在轮次已结束：没有结果的调用显示「已中断」。 */
  turnEnded?: boolean;
}) {
  const toolName = useToolLabel();
  const fileExploreTitle = useFileExploreTitle();
  if (group.length === 1) {
    return <CompactToolRow item={group[0]} grouped={false} mixed={false} turnEnded={turnEnded} />;
  }

  const first = group[0];
  const action = toolAction(first.input);
  const isFileExplore = groupKey === FILE_EXPLORE_GROUP_KEY;
  const counts = countFileExplore(group);
  const mixed = isFileExplore && counts.reads > 0 && counts.searches > 0;
  const searchOnly =
    (isFileExplore && counts.reads === 0) ||
    (first.toolName === TOOL_NAME_CONVERSATION && action === CONVERSATION_ACTION_SEARCH);
  return (
    <CollapsibleToolCallGroup
      title={isFileExplore ? fileExploreTitle(group) : toolName(first.toolName, action)}
      icon={searchOnly ? <Search size={TOOL_ICON_SIZE_SMALL} /> : undefined}
    >
      {group.map((item) => (
        <CompactToolRow
          key={item.toolCallId}
          item={item}
          grouped
          mixed={mixed}
          turnEnded={turnEnded}
        />
      ))}
    </CollapsibleToolCallGroup>
  );
}
