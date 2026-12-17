import { useState, type ReactNode } from "react";
import {
  COLLAPSIBLE_TOOL_GROUP_CLASS,
  COLLAPSIBLE_TOOL_TRIGGER_CLASS,
  TOOL_DETAIL_SEPARATOR,
  TOOL_INPUT_FIELD_ACTION_NAME,
  TOOL_INPUT_FIELD_COMMAND,
  TOOL_INPUT_FIELD_LIMIT,
  TOOL_INPUT_FIELD_OFFSET,
  TOOL_INPUT_FIELD_PATH,
  TOOL_READ_LINE_PREFIX,
  TOOL_STATUS_RUNNING,
} from "../constants";
import {
  ToolExpandChevron,
  ToolOutputText,
  ToolStatusIcon,
  type ToolCallStatus,
} from "./ToolStatusBadges";
import { displayToolOutput } from "../../../features/chat/tool-output/toolOutputDisplay";
import { Collapse } from "../../../shared/ui/Collapse";
import { ToolActivityLabel } from "../../../features/chat/tool-activity/ToolActivityLabel";
import { extractJsonString } from "../../../features/chat/tool-activity/toolInputJson";
import { tChat } from "../../../i18n/t";
import {
  CHAT_STEP_DETAIL_CLASS,
  CHAT_STEP_ROW_CLASS,
  CHAT_STEP_ROW_HOVER_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import {
  buildSearchSummary,
  searchDetailText,
} from "../../../features/chat/compact-tools/searchSummary";
import {
  COLLAPSIBLE_TOOL_TITLE_CLASS,
  COMPACT_ROW_ICON_CLASS,
} from "../../../features/chat/compact-tools/constants";

export {
  isFailedToolStatus,
  ToolStatusGlyph,
  ToolStatusIcon,
  type ToolCallStatus,
} from "./ToolStatusBadges";
export { CompactToolCallCard, type CompactToolCallResult } from "./CompactToolCallCard";
export { extractJsonString } from "../../../features/chat/tool-activity/toolInputJson";

/** 从（可能尚未拼全的流式）工具入参里取数字字段。 */
export function extractJsonNumber(input: string, key: string): number | undefined {
  if (!input) return undefined;
  const re = new RegExp(`"${key}"\\s*:\\s*(\\d+)`);
  const m = input.match(re);
  return m ? Number(m[1]) : undefined;
}

/** action_name 实时显示：流式途中只要该字段闭合即可读出，不必等整段完成。 */
export function parseActionName(input: string): string {
  return extractJsonString(input, TOOL_INPUT_FIELD_ACTION_NAME);
}

export function baseName(path: string): string {
  if (!path) return "";
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function parseOutputLineRange(output?: string): { startLine: number; endLine: number } | null {
  if (!output) return null;
  const lines = output.split("\n");
  let startLine: number | null = null;
  let endLine: number | null = null;
  for (const line of lines) {
    const m = line.match(/^(\d+)\|/);
    if (!m) continue;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) continue;
    if (startLine === null) startLine = n;
    endLine = n;
  }
  return startLine !== null && endLine !== null ? { startLine, endLine } : null;
}

/** read 展示摘要：文件名 + Lx-y（offset 为 0 基行偏移，展示按 1 基）。 */
export function buildReadSummary(
  input: string,
  output?: string,
): {
  path: string;
  fileName: string;
  startLine: number;
  endLine: number;
  label: string;
} {
  const path = extractJsonString(input, TOOL_INPUT_FIELD_PATH);
  const name = baseName(path);
  const outputRange = parseOutputLineRange(output);
  const offset = extractJsonNumber(input, TOOL_INPUT_FIELD_OFFSET) ?? 0;
  const limit = extractJsonNumber(input, TOOL_INPUT_FIELD_LIMIT) ?? 0;
  const fallbackStart = offset + 1;
  const fallbackEnd = limit > 0 ? offset + limit : fallbackStart;
  const startLine = outputRange?.startLine ?? fallbackStart;
  const endLine = outputRange?.endLine ?? fallbackEnd;
  const fileName = name || tChat("tool.unknownFile");
  return {
    path,
    fileName,
    startLine,
    endLine,
    label: `${fileName} ${TOOL_READ_LINE_PREFIX}${startLine}-${endLine}`,
  };
}

/**
 * 搜索行 detail：「搜索词 · 范围 · glob · 仅文件名」。搜索词优先 `query`（text_file search），
 * 兼容旧 grep 的 `pattern`；范围转成相对工作区路径，工作区外只留最后两级。
 */
export function buildGrepTooltip(input: string, workspaceRoot?: string | null): string {
  const summary = buildSearchSummary(input, extractJsonString, workspaceRoot);
  return searchDetailText(summary, tChat("tool.search.filesOnly"));
}

/** web_search 卡片摘要：query · provider · N 条。 */
export function buildWebSearchSummary(input: string, output?: string): string {
  const query = extractJsonString(input, "query");
  let provider = "";
  let count = "";
  if (output) {
    const meta = output.split("\n")[0] || "";
    const providerMatch = meta.match(/provider=(\S+)/);
    const countMatch = meta.match(/count=(\d+)/);
    if (providerMatch) provider = providerMatch[1];
    if (countMatch) count = countMatch[1];
  }
  const parts = [query, provider, count ? `${count}` : ""].filter(Boolean);
  return parts.join(TOOL_DETAIL_SEPARATOR);
}

const FETCH_PAGE_HEADER_LINES = 6;
const FETCH_PAGE_URL_PREFIX = "URL:";

/** fetch_page 实际读取的网址：优先取结果头里（跳转后）的 URL，退回入参。 */
export function fetchPageUrl(input: string, output?: string): string {
  const requested = extractJsonString(input, "url");
  if (!output) return requested;
  for (const line of output.split("\n").slice(0, FETCH_PAGE_HEADER_LINES)) {
    if (line.startsWith(FETCH_PAGE_URL_PREFIX)) {
      return line.slice(FETCH_PAGE_URL_PREFIX.length).trim() || requested;
    }
  }
  return requested;
}

/** fetch_page 卡片摘要：hostname/path · truncated/cached。 */
export function buildFetchPageSummary(input: string, output?: string): string {
  const url = fetchPageUrl(input, output);
  let truncated = false;
  let cached = false;
  if (output) {
    for (const line of output.split("\n").slice(0, FETCH_PAGE_HEADER_LINES)) {
      if (line.includes("(truncated)")) truncated = true;
      if (line.includes("(cached)")) cached = true;
    }
  }
  let host = url;
  try {
    if (url) host = new URL(url).hostname || url;
  } catch {
    /* keep raw */
  }
  const flags = [truncated ? "truncated" : "", cached ? "cached" : ""].filter(Boolean).join("+");
  if (host && flags) return `${host}${TOOL_DETAIL_SEPARATOR}${flags}`;
  return host || flags;
}

export function ExpandableToolCallCard({
  icon,
  label,
  input,
  output,
  status,
  inputDetail,
  toolName,
  resultTool,
  badge,
  detail,
}: {
  icon: ReactNode;
  label: string;
  /** 标题后的分类徽标（如记忆档位）与补充说明。 */
  badge?: ReactNode;
  detail?: string;
  /** 给了时进行中标题改显示工具正式名。 */
  toolName?: string;
  /** 解读结果用的真实工具名；缺省取 toolName。 */
  resultTool?: string;
  input: string;
  output?: string;
  status: ToolCallStatus;
  /** 入参里值得给用户看的部分（已整理成文字），不显示入参 JSON 原文。 */
  inputDetail?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const command = extractJsonString(input, TOOL_INPUT_FIELD_COMMAND);
  const shownOutput = displayToolOutput(resultTool ?? toolName ?? "", input, output, tChat);
  const expandable = Boolean(inputDetail || command || shownOutput);

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        disabled={!expandable}
        aria-expanded={expandable && expanded}
        className={`${CHAT_STEP_ROW_CLASS} ${expandable ? CHAT_STEP_ROW_HOVER_CLASS : ""}`}
      >
        <ToolActivityLabel
          {...{ icon, label, toolName, input }}
          running={status === TOOL_STATUS_RUNNING}
          iconClassName="inline-flex shrink-0 text-fg-subtle"
          labelClassName="min-w-0 truncate font-mono text-fg-secondary"
        />
        {badge}
        {detail && <span className="min-w-0 truncate text-fg-muted">{detail}</span>}
        <span className="ml-auto inline-flex shrink-0 items-center gap-2 text-fg-subtle">
          <ToolStatusIcon status={status} />
          {expandable && <ToolExpandChevron expanded={expanded} />}
        </span>
      </button>
      <Collapse open={expandable && expanded}>
        <div className={`${CHAT_STEP_DETAIL_CLASS} space-y-1`}>
          {inputDetail && <ToolOutputText text={inputDetail} />}
          {command && (
            <div className="font-mono break-all text-caption text-fg-muted">{command}</div>
          )}
          {shownOutput && <ToolOutputText text={shownOutput} />}
        </div>
      </Collapse>
    </div>
  );
}

export function CollapsibleToolCallGroup({
  title,
  icon,
  children,
  autoExpanded = false,
}: {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  /** 未手动切换时跟随该值（如推理进行中展开、结束收起）；用户点过就以用户为准。 */
  autoExpanded?: boolean;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? autoExpanded;

  return (
    <div data-testid="collapsible-tool-call-group" className={COLLAPSIBLE_TOOL_GROUP_CLASS}>
      <button
        type="button"
        onClick={() => setUserExpanded(!expanded)}
        className={COLLAPSIBLE_TOOL_TRIGGER_CLASS}
        aria-expanded={expanded}
      >
        {icon && <span className={COMPACT_ROW_ICON_CLASS}>{icon}</span>}
        <span className={`ant-think-status-text ${COLLAPSIBLE_TOOL_TITLE_CLASS}`}>{title}</span>
        <span className="ant-think-status-down-icon inline-flex shrink-0">
          <ToolExpandChevron expanded={expanded} />
        </span>
      </button>
      <Collapse open={expanded}>
        <div className="space-y-1 pl-3 pt-1">{children}</div>
      </Collapse>
    </div>
  );
}
