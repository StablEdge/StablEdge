import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import {
  TOOL_ICON_SIZE_SMALL,
  TOOL_STATUS_FAILED,
  TOOL_STATUS_INTERRUPTED,
  TOOL_STATUS_NOT_EXECUTED,
  TOOL_STATUS_RUNNING,
  TOOL_STATUS_SUCCESS,
} from "../constants";
import { truncateToolOutput } from "./truncateToolOutput";
import { tChat } from "../../../i18n/t";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";

export type ToolCallStatus =
  | typeof TOOL_STATUS_RUNNING
  | typeof TOOL_STATUS_SUCCESS
  | typeof TOOL_STATUS_FAILED
  | typeof TOOL_STATUS_INTERRUPTED
  | typeof TOOL_STATUS_NOT_EXECUTED;

/** 失败一类的状态（失败 / 未执行）：展开错误说明、危险色、不给打开入口都按它判。 */
export function isFailedToolStatus(status: ToolCallStatus | undefined): boolean {
  return status === TOOL_STATUS_FAILED || status === TOOL_STATUS_NOT_EXECUTED;
}

const TOOL_STATUS_TAG: Record<ToolCallStatus, { tone: StatusTagTone; labelKey: string }> = {
  [TOOL_STATUS_RUNNING]: { tone: "run", labelKey: "tool.status.running" },
  [TOOL_STATUS_SUCCESS]: { tone: "ok", labelKey: "tool.status.success" },
  [TOOL_STATUS_FAILED]: { tone: "bad", labelKey: "tool.status.failed" },
  [TOOL_STATUS_INTERRUPTED]: { tone: "off", labelKey: "tool.status.interrupted" },
  [TOOL_STATUS_NOT_EXECUTED]: { tone: "bad", labelKey: "tool.status.notExecuted" },
};

const TOOL_OUTPUT_TEXT_CLASS = "font-mono break-all whitespace-pre-wrap text-caption text-fg-muted";

/**
 * 轻量行（联网调研、紧凑工具行）的状态小图标：成功时保持原样（只显示图标，不换文字标签）。
 * 紧凑行失败且带错误说明时改用 `ToolStatusIcon` 的「失败」标签，并可展开查看说明。
 */
export function ToolStatusGlyph({
  status,
  className = "",
}: {
  status: ToolCallStatus;
  className?: string;
}) {
  if (isFailedToolStatus(status)) {
    return (
      <SlotIcon
        slot={ICON_SLOT.STATUS_ERROR}
        size={TOOL_ICON_SIZE_SMALL}
        className={`text-danger ${className}`}
      />
    );
  }
  if (status === TOOL_STATUS_SUCCESS) {
    return (
      <SlotIcon
        slot={ICON_SLOT.STATUS_SUCCESS}
        size={TOOL_ICON_SIZE_SMALL}
        className={`text-fg-muted ${className}`}
      />
    );
  }
  if (status === TOOL_STATUS_INTERRUPTED) {
    return (
      <SlotIcon
        slot={ICON_SLOT.STATUS_INTERRUPTED}
        size={TOOL_ICON_SIZE_SMALL}
        className={`text-fg-subtle ${className}`}
        aria-label={tChat(TOOL_STATUS_TAG[status].labelKey)}
      />
    );
  }
  return (
    <SlotIcon
      slot={ICON_SLOT.STATUS_RUNNING}
      size={TOOL_ICON_SIZE_SMALL}
      className={`animate-spin text-fg-subtle ${className}`}
    />
  );
}

/** 工具状态用文字标签显示（运行中 / 成功 / 失败 / 已中断 / 未执行），不只靠图标。 */
export function ToolStatusIcon({
  status,
  className = "",
}: {
  status: ToolCallStatus;
  className?: string;
}) {
  const { tone, labelKey } = TOOL_STATUS_TAG[status];
  return (
    <StatusTag tone={tone} className={className}>
      {tChat(labelKey)}
    </StatusTag>
  );
}

/** 可展开行尾的展开 / 收起箭头。 */
export function ToolExpandChevron({ expanded }: { expanded: boolean }) {
  return expanded ? (
    <SlotIcon slot={ICON_SLOT.TOOL_COLLAPSE} size={TOOL_ICON_SIZE_SMALL} />
  ) : (
    <SlotIcon slot={ICON_SLOT.TOOL_EXPAND} size={TOOL_ICON_SIZE_SMALL} />
  );
}

/** 工具卡展开后的入参说明 / 结果正文（已是给用户看的文字，超长截断）。 */
export function ToolOutputText({ text }: { text: string }) {
  return <div className={TOOL_OUTPUT_TEXT_CLASS}>{truncateToolOutput(text)}</div>;
}
