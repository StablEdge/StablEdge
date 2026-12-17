import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpToolView } from "../../../generated/commands";
import { Switch } from "../../../shared/ui/Switch";
import { ToneTag, type ToneTagTone } from "../../../shared/ui/ToneTag";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { TOOL_STATE_CHANGED, TOOL_STATE_NEW, TOOL_STATE_REMOVED } from "./constants";
import { McpAnnotationBadges } from "./McpAnnotationBadges";
import type { ApprovalNote } from "./mcpApprovalNote";
import { McpToolDiff } from "./McpToolDiff";
import { toolAnnotationFlags } from "./mcpView";

const APPROVAL_TONE: Readonly<Record<string, ToneTagTone>> = {
  ask: "neutral",
  always: "success",
  paused: "warning",
  blocked: "warning",
};

/** 工具列表一行：开关、名称与说明、审批状态、注解、新增 / 变更标记，已变更的可展开 diff。 */
export function McpToolRow({
  tool,
  approvalNote = null,
  onToggle,
  onAccept,
}: {
  tool: McpToolView;
  /** 审批状态后的补充说明（来自工具级 / 服务器级规则）。 */
  approvalNote?: ApprovalNote | null;
  onToggle: (next: boolean) => void;
  onAccept: () => void;
}) {
  const { t } = useTranslation("skills");
  const [showDiff, setShowDiff] = useState(false);
  const removed = tool.state === TOOL_STATE_REMOVED;
  const pending = tool.state === TOOL_STATE_NEW || tool.state === TOOL_STATE_CHANGED;
  return (
    <li data-testid="mcp-tool-row" className="space-y-1.5 px-3 py-2.5">
      <div className="flex items-start gap-3">
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-body text-fg">{tool.name}</span>
            {tool.title && <span className="text-caption text-fg-muted">{tool.title}</span>}
            {tool.state !== "accepted" && (
              <ToneTag tone={removed ? "neutral" : "warning"}>
                {t(`mcp.toolState.${tool.state}`)}
              </ToneTag>
            )}
            <ToneTag tone={APPROVAL_TONE[tool.approvalState] ?? "neutral"}>
              {t(`mcp.toolApproval.${tool.approvalState}`, tool.approvalState)}
            </ToneTag>
            {approvalNote && (
              <span className="text-micro text-fg-subtle">
                {t(`mcp.toolApprovalNote.${approvalNote}`)}
              </span>
            )}
          </span>
          {tool.description && (
            <span className="line-clamp-2 block text-caption text-fg-muted">
              {tool.description}
            </span>
          )}
          <McpAnnotationBadges flags={toolAnnotationFlags(tool.annotations)} selfReported />
        </span>
        <Switch
          size="sm"
          checked={tool.enabled}
          disabled={removed}
          onChange={onToggle}
          ariaLabel={t("mcp.tools.toggle", { name: tool.name })}
        />
      </div>
      {pending && (
        <div className="flex flex-wrap items-center gap-2">
          {tool.state === TOOL_STATE_CHANGED && (
            <button
              type="button"
              onClick={() => setShowDiff((v) => !v)}
              className="text-micro text-fg-muted hover:text-fg-secondary hover:underline"
            >
              {showDiff ? t("mcp.tools.hideDiff") : t("mcp.tools.showDiff")}
            </button>
          )}
          <button type="button" onClick={onAccept} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
            {t("mcp.tools.accept")}
          </button>
        </div>
      )}
      {showDiff && <McpToolDiff previous={tool.previous} current={tool.current} />}
    </li>
  );
}
