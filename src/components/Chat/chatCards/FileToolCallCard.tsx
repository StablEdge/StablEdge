import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FilePlus2, ArrowUpRight, ChevronDown, ChevronRight } from "../../../shared/ui/icons";
import { StatusTag } from "../../../shared/ui/StatusTag";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_DIFF_FRAME_CLASS,
  CHAT_DIFF_HOST_CLASS,
  CHAT_FILE_CARD_FRAME_CLASS,
  CHAT_DIFF_STAT_ADD_CLASS,
  CHAT_DIFF_STAT_DEL_CLASS,
  CHAT_FILE_HEADER_CLASS,
  CHAT_LINK_TEXT_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import { resolveWorkspacePath } from "../../../stores/workspacePath";
import { wantsDirectOpen } from "../../../features/chat-peek/openFromChat";
import { openWith } from "../../../features/open-with/openWith";
import { baseName } from "../../Layout/projectFiles/fileActions";
import { FileIcon } from "../../fileIcons/FileIcon";
import { MiniMonacoDiff } from "../../editor/MiniMonacoDiff";
import { estimateMiniDiffHeight } from "../../editor/miniDiffHeight";
import { MINI_DIFF_MAX_HEIGHT } from "../../editor/constants";
import { FILE_CARD_LINE_LOOKUP_MAX_BYTES, TOOL_CARD_CLASS } from "../constants";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { OpenInEditorMenu } from "./OpenInEditorMenu";
import { useCardContextMenu } from "./CardOpenMenu";
import { useNearViewport } from "../../../features/chat/render-window/useNearViewport";
import {
  parseFileEdit,
  fileEditStats,
  fileEditDiffSides,
  firstEditLine,
  parseEditLineRanges,
  FILE_CREATE_TOOL,
  isFileEditTool,
  type FileEditLineRange,
} from "../../../stores/streamHandlers/toolFileEdits";

function partialJsonString(input: string, key: string): string {
  if (!input) return "";
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const match = input.match(re);
  if (!match) return "";
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1] ?? "";
  }
}

/**
 * 迷你 diff 离屏时的占位：与 `MiniMonacoDiff` 的外层容器同尺寸、同边框，只是没有
 * 编辑器实例。高度用两侧行数估算（与编辑器挂载时的初始高度同一来源），使离屏卡片
 * 的版面在实例创建前后基本不变，滚动锚点不会因为它跳动。
 */
function MiniDiffPlaceholder({
  original,
  modified,
  expanded,
}: {
  original: string;
  modified: string;
  expanded: boolean;
}) {
  const estimated = estimateMiniDiffHeight(original, modified);
  return (
    <div
      data-testid="mini-diff-placeholder"
      style={{ height: expanded ? estimated : Math.min(estimated, MINI_DIFF_MAX_HEIGHT) }}
      className={`w-full ${CHAT_DIFF_FRAME_CLASS}`}
    />
  );
}

/**
 * file_create / file_modify 的可读工具卡片：头部展示文件类型图标 + 文件名 + 红绿
 * `+/-` 统计，下方常驻内嵌红绿迷你 diff。
 *
 * diff **不支持收起**——这张卡的全部价值就是"改了什么"，藏起来它就只剩一个文件名。
 * 长改动默认裁到几行加渐变淡出，免得一次大改动把对话冲掉；点卡片就地撑到完整高度
 * 看全部变动，再点收回裁切。
 *
 * Monaco 实例只在卡片进入视口预留带时创建、离开即释放（`useNearViewport`）；一页历史
 * 里可能有上百张这种卡，全部常驻实例会让标签切换和首屏挂载停顿数秒。离屏期间以等高
 * 占位顶住版面，展开态保留在卡片上，实例回来后照常生效。
 *
 * 点文件名是另一件事：在右侧富编辑器打开并定位到首个改动行——**只有这一步**会占用
 * 编辑器，agent 写盘本身保持静默。右上角 ↗ 是菜单，可选内置编辑器或本机外部编辑器。
 *
 * 解析失败返回 null，由调用方回退到通用工具折叠展示。
 */
export function FileToolCallCard({
  toolName,
  input,
  output,
  failed,
  cancelled,
  executed,
  turnEnded = false,
}: {
  toolName: string;
  input: string;
  output?: string;
  failed?: boolean;
  /** 流结束收尾打的取消标记 / 所在轮已结束：没有结果就是「已中断」，不再显示写入中。 */
  cancelled?: boolean;
  /** 结果段带 `executed: false`：写盘被拦下、文件没动，按失败样式显示「未执行」。 */
  executed?: boolean;
  turnEnded?: boolean;
}) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  // 只有内容真超出裁切上限才给展开入口，否则点了没有任何变化。
  const [overflow, setOverflow] = useState(false);
  const [diffHost, setDiffHost] = useState<HTMLDivElement | null>(null);
  const diffNearViewport = useNearViewport(diffHost);
  const info = parseFileEdit(toolName, input);
  const notExecuted = executed === false;
  const isFailed = notExecuted || !!failed || String(output ?? "").startsWith("Error");
  // 右键与 ↗ 是同一份菜单，只在 ↗ 可用（参数收齐且未失败）时接管右键。
  const contextMenu = useCardContextMenu(!!info && !isFailed);
  if (!info && !isFileEditTool(toolName)) return null;

  const isCreate = (info?.toolName ?? toolName) === FILE_CREATE_TOOL;
  const partialPath = partialJsonString(input, "path");
  const path = info?.path ?? partialPath;
  const name = path ? baseName(path) : isCreate ? "准备创建文件…" : "准备修改文件…";
  const done = !!output;
  const interrupted = !done && (turnEnded || !!cancelled);
  const sides = info ? fileEditDiffSides(info) : null;
  const stats = info ? fileEditStats(info) : { added: 0, removed: 0 };
  // 写盘时由工具报告的真实行号；旧消息没有，退回按内容匹配首个改动行。
  const ranges = isFailed ? [] : parseEditLineRanges(output);
  const range = ranges[0] ?? null;
  // 多段替换在 diff 里是拼接片段，连续行号会误导，只在单段时标真实行号。
  const diffFirstLine = isCreate ? 1 : (info?.edits.length ?? 0) > 1 ? undefined : range?.start;
  const rangeLabel = (r: FileEditLineRange) =>
    r.start === r.end ? `L${r.start}` : `L${r.start}–${r.end}`;

  // 在预览窗 / 编辑器标签打开目标文件并定位到首个改动行，同时在文件树中展开祖先目录、
  // 滚动到该文件并高亮（类 Cursor）。没有工具报告的行号时，等正文读入后按内容算。
  const onOpen = async (e?: React.MouseEvent, direct = wantsDirectOpen(e)) => {
    e?.stopPropagation();
    if (!info) return;
    await openWith(
      { path: resolveWorkspacePath(info.path), source: "toolCard", direct },
      {
        line: range?.start ?? null,
        range:
          range ??
          ((content: string) => {
            const line = firstEditLine(content, info);
            return { start: line, end: line };
          }),
      },
    );
  };

  // 外部编辑器不经内置编辑器：读盘上开头一段算行号；读不到、或改动不在这段里就从第 1 行打开。
  const resolveExternalLine = async (): Promise<number> => {
    if (range) return range.start;
    if (!info) return 1;
    try {
      const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
        path: resolveWorkspacePath(info.path),
        maxBytes: FILE_CARD_LINE_LOOKUP_MAX_BYTES,
      });
      return firstEditLine(head.text, info);
    } catch {
      return 1;
    }
  };

  const canExpand = !!sides && overflow;
  const toggle = () => {
    if (canExpand) setExpanded((v) => !v);
  };

  return (
    <div
      role={canExpand ? "button" : undefined}
      tabIndex={canExpand ? 0 : undefined}
      onClick={toggle}
      onContextMenu={contextMenu.onContextMenu}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      }}
      title={
        canExpand
          ? expanded
            ? "收起为摘要"
            : "展开完整改动"
          : info
            ? undefined
            : "正在接收文件编辑参数"
      }
      className={`${TOOL_CARD_CLASS} ${CHAT_FILE_CARD_FRAME_CLASS} transition-colors ${
        canExpand ? "cursor-pointer hover:bg-chat-hover" : "cursor-default"
      }`}
    >
      <div className={CHAT_FILE_HEADER_CLASS}>
        <span className="shrink-0 text-fg-subtle">
          {canExpand ? (
            expanded ? (
              <ChevronDown size={CHAT_BLOCK_ICON_SIZE} />
            ) : (
              <ChevronRight size={CHAT_BLOCK_ICON_SIZE} />
            )
          ) : (
            <ChevronDown size={CHAT_BLOCK_ICON_SIZE} className="opacity-0" />
          )}
        </span>
        <span className="shrink-0">
          {isCreate ? (
            <FilePlus2 size={CHAT_BLOCK_ICON_SIZE} className="text-fg-muted" />
          ) : (
            <FileIcon fileName={name} size={CHAT_BLOCK_ICON_SIZE} />
          )}
        </span>
        <button
          onClick={(e) => void onOpen(e)}
          disabled={!info}
          title={info ? `在编辑器打开 ${info.path}` : "正在接收文件编辑参数"}
          className={`min-w-0 truncate font-mono text-fg ${CHAT_LINK_TEXT_CLASS}`}
        >
          {name}
        </button>
        <span className="shrink-0 flex items-center gap-1.5 text-micro font-mono tabular-nums">
          {stats.added > 0 && <span className={CHAT_DIFF_STAT_ADD_CLASS}>+{stats.added}</span>}
          {stats.removed > 0 && <span className={CHAT_DIFF_STAT_DEL_CLASS}>-{stats.removed}</span>}
          {range && (
            <span
              data-testid="file-card-lines"
              title={ranges
                .map((r) => t("tool.fileEditLines", { start: r.start, end: r.end }))
                .join("\n")}
              className="text-fg-subtle"
            >
              {rangeLabel(range)}
              {ranges.length > 1 && ` +${ranges.length - 1}`}
            </span>
          )}
        </span>
        {!isFailed &&
          (info ? (
            <OpenInEditorMenu
              path={resolveWorkspacePath(info.path)}
              onOpenBuiltin={() => void onOpen(undefined, true)}
              resolveLine={resolveExternalLine}
              contextAnchor={contextMenu.anchor}
              onContextClose={contextMenu.close}
            />
          ) : (
            <button
              disabled
              title={t("tool.receivingFileEdit")}
              className="ml-auto shrink-0 rounded-chat-tag p-0.5 text-fg-subtle"
            >
              <ArrowUpRight size={CHAT_BLOCK_ICON_SIZE} />
            </button>
          ))}
        <span className={isFailed ? "ml-auto shrink-0" : "shrink-0"}>
          {isFailed ? (
            <StatusTag tone="bad">
              {t(notExecuted ? "tool.status.notExecuted" : "tool.status.failed")}
            </StatusTag>
          ) : done ? (
            <StatusTag tone="ok">{t("tool.status.written")}</StatusTag>
          ) : interrupted ? (
            <StatusTag tone="off">{t("tool.status.interrupted")}</StatusTag>
          ) : (
            <StatusTag tone="run">{t("tool.status.writing")}</StatusTag>
          )}
        </span>
      </div>
      {sides && (
        <div ref={setDiffHost} className={CHAT_DIFF_HOST_CLASS}>
          {diffNearViewport ? (
            <MiniMonacoDiff
              path={info!.path}
              original={sides.original}
              modified={sides.modified}
              expanded={expanded}
              onOverflowChange={setOverflow}
              firstLine={diffFirstLine}
              frameClassName={CHAT_DIFF_FRAME_CLASS}
            />
          ) : (
            <MiniDiffPlaceholder
              original={sides.original}
              modified={sides.modified}
              expanded={expanded}
            />
          )}
        </div>
      )}
    </div>
  );
}
