import { useState, type MouseEvent, type ReactNode } from "react";
import {
  COMPACT_TOOL_CARD_CLASS,
  TOOL_FAILURE_TOOLTIP_MAX_CHARS,
  TOOL_STATUS_RUNNING,
} from "../constants";
import {
  isFailedToolStatus,
  ToolExpandChevron,
  ToolOutputText,
  ToolStatusGlyph,
  ToolStatusIcon,
  type ToolCallStatus,
} from "./ToolStatusBadges";
import { displayToolOutput } from "../../../features/chat/tool-output/toolOutputDisplay";
import { Collapse } from "../../../shared/ui/Collapse";
import { ToolActivityLabel } from "../../../features/chat/tool-activity/ToolActivityLabel";
import { tChat } from "../../../i18n/t";
import { CHAT_STEP_DETAIL_CLASS } from "../../../features/chat/surface/chatSurfaceStyles";
import {
  COMPACT_ROW_DETAIL_CLASS,
  COMPACT_ROW_FIXED_CLASS,
  COMPACT_ROW_ICON_CLASS,
  COMPACT_ROW_LABEL_CLASS,
  COMPACT_ROW_META_CLASS,
  COMPACT_ROW_WRAPPER_CLASS,
} from "../../../features/chat/compact-tools/constants";

/** 失败时用来取错误说明的原始调用；只在失败时解读，成功行不受影响。 */
export type CompactToolCallResult = {
  toolName: string;
  input: string;
  output?: string;
};

/** 失败行的用户可见错误说明（与可展开工具卡同一套提取规则，不含原始 JSON）；非失败返回空串。 */
function failureDetailOf(status: ToolCallStatus | undefined, result?: CompactToolCallResult) {
  if (!isFailedToolStatus(status) || !result) return "";
  return (
    displayToolOutput(result.toolName, result.input, result.output, tChat) ||
    tChat("tool.output.failed")
  );
}

const TOOLTIP_ELLIPSIS = "…";

/** 悬停提示用的错误摘要：说明首行，过长截断。 */
function failureTooltipOf(detail: string): string {
  const firstLine = detail.trim().split("\n", 1)[0].trim();
  return firstLine.length > TOOL_FAILURE_TOOLTIP_MAX_CHARS
    ? `${firstLine.slice(0, TOOL_FAILURE_TOOLTIP_MAX_CHARS)}${TOOLTIP_ELLIPSIS}`
    : firstLine;
}

export function CompactToolCallCard({
  icon,
  label,
  detail,
  detailTitle,
  detailIcon,
  badge,
  meta,
  status,
  result,
  onClick,
  trailing,
  onContextMenu,
}: {
  icon?: ReactNode;
  label?: string;
  /** 行内摘要；过长时省略号截断，完整内容放 `detailTitle` 悬停提示。 */
  detail?: string;
  /** 悬停提示（如完整路径）；缺省取 detail。失败行改显示错误摘要。 */
  detailTitle?: string;
  /** 行尾补充信息（如命中数），放在状态前、不被挤掉。 */
  meta?: string;
  /** 分类徽标（如记忆档位），放在 detail 之前。 */
  badge?: ReactNode;
  /** 可打开地址（文件 / 网址）前的圆形徽标，紧贴 detail 之前。 */
  detailIcon?: ReactNode;
  status?: ToolCallStatus;
  /** 给了时失败行显示「失败」标签，并可展开查看错误说明。 */
  result?: CompactToolCallResult;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** 行尾操作（如 ↗ 菜单），放在按钮外避免嵌套 button。 */
  trailing?: ReactNode;
  onContextMenu?: (event: MouseEvent) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const failureDetail = failureDetailOf(status, result);
  const expandable = Boolean(failureDetail);
  const handleClick = expandable ? () => setExpanded((value) => !value) : onClick;

  const content = (
    <button
      type="button"
      data-testid="compact-tool-call-card"
      onClick={handleClick}
      disabled={!handleClick}
      aria-expanded={expandable ? expanded : undefined}
      title={expandable ? failureTooltipOf(failureDetail) : detailTitle || detail || undefined}
      className={COMPACT_TOOL_CARD_CLASS}
    >
      <ToolActivityLabel
        {...{ icon, label }}
        running={status === TOOL_STATUS_RUNNING && Boolean(label)}
        iconClassName={COMPACT_ROW_ICON_CLASS}
        labelClassName={COMPACT_ROW_LABEL_CLASS}
      />
      {badge && <span className={COMPACT_ROW_FIXED_CLASS}>{badge}</span>}
      {detail && detailIcon}
      {detail && (
        <span data-testid="compact-tool-call-detail" className={COMPACT_ROW_DETAIL_CLASS}>
          {detail}
        </span>
      )}
      {meta && (
        <span data-testid="compact-tool-call-meta" className={COMPACT_ROW_META_CLASS}>
          {meta}
        </span>
      )}
      {status && (
        <span className={COMPACT_ROW_FIXED_CLASS}>
          {expandable ? <ToolStatusIcon status={status} /> : <ToolStatusGlyph status={status} />}
        </span>
      )}
      {expandable && (
        <span className={COMPACT_ROW_FIXED_CLASS}>
          <ToolExpandChevron expanded={expanded} />
        </span>
      )}
    </button>
  );

  const row =
    !trailing && !onContextMenu ? (
      content
    ) : (
      <div className={COMPACT_ROW_WRAPPER_CLASS} onContextMenu={onContextMenu}>
        {content}
        {trailing}
      </div>
    );
  if (!expandable) return row;
  return (
    <div>
      {row}
      <Collapse open={expanded}>
        <div className={CHAT_STEP_DETAIL_CLASS}>
          <ToolOutputText text={failureDetail} />
        </div>
      </Collapse>
    </div>
  );
}
