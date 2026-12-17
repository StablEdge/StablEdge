import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Plug } from "../../../../shared/ui/icons";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { setApprovalEdit } from "../../../chat/approval-edits/approvalEdits";
import {
  DecisionCard,
  useApprovalDeadlineChip,
  type ApprovalTiming,
} from "../../../chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
  CHAT_CODE_TAG_CLASS,
  CHAT_FIELD_CLASS,
  CHAT_INSET_CLASS,
} from "../../../chat/surface/chatSurfaceStyles";
import {
  APPROVAL_NOTE_MAX_CHARS,
  DECISION,
  EDIT_KEY_DECISION,
  EDIT_KEY_NOTE,
  MCP_TOOL_CARD_ICON_SIZE,
  type McpDecision,
} from "../constants";
import { McpAnnotationBadges } from "../McpAnnotationBadges";
import { McpToolDiff } from "../McpToolDiff";
import { stableJson } from "../mcpView";
import { ALWAYS_SERVER_CONFIRM_KEY } from "../constantsAllow";
import { MCP_ASK_REASON_I18N, type McpApprovalPayload } from "./mcpApprovalPayload";

const ROW_CLASS = "flex flex-wrap items-center gap-1.5 text-caption text-fg-subtle";
const NOTE_ROWS = 2;

/** 每个决定对应的按钮文案与样式；第一个放行项用主按钮，其余次要。 */
const DECISION_LABEL_KEY: Readonly<Record<McpDecision, string>> = {
  once: "mcp.approval.choice.once",
  thread: "mcp.approval.choice.thread",
  always_tool: "mcp.approval.choice.alwaysTool",
  always_server: "mcp.approval.choice.alwaysServer",
  deny: "mcp.approval.choice.deny",
};

/**
 * 对话内的 MCP 工具确认卡（设计 §10.5）。只给宿主 `choices` 里的选项；决定经审批协议的
 * `edits`（`mcp_decision` / `mcp_note`）回传，拒绝时 approved=false。不提供「本轮全部允许」：
 * MCP 的放行粒度由这里的五个选项决定，作用域始终是 once。
 */
export function McpApprovalCard({
  approvalId,
  payload,
  toolInput,
  timing,
  onApprove,
}: {
  approvalId: string;
  payload: McpApprovalPayload;
  toolInput: Record<string, unknown>;
  /** 限时：剩余秒数（不限时为 null）与「此类不限时」开关的类别。 */
  timing: ApprovalTiming;
  onApprove: (approved: boolean, scope: "once") => void;
}) {
  const { t } = useTranslation(["chat", "skills"]);
  const [showParams, setShowParams] = useState(false);
  const [confirmServer, setConfirmServer] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const chip = useApprovalDeadlineChip(timing);
  const allows = payload.choices.filter((choice) => choice !== DECISION.DENY);
  const flags = Object.entries(payload.annotations)
    .filter(([, on]) => on)
    .map(([key]) => key);

  const submit = (decision: McpDecision) => {
    setApprovalEdit(approvalId, EDIT_KEY_DECISION, decision);
    const trimmed = note.trim();
    setApprovalEdit(
      approvalId,
      EDIT_KEY_NOTE,
      decision === DECISION.DENY && trimmed ? trimmed : null,
    );
    onApprove(decision !== DECISION.DENY, "once");
  };

  const onChoice = (decision: McpDecision) => {
    if (decision === DECISION.ALWAYS_SERVER && !confirmServer) {
      setConfirmServer(true);
      return;
    }
    submit(decision);
  };

  return (
    <DecisionCard
      testId="mcp-approval-card"
      icon={<Plug size={CHAT_BLOCK_ICON_SIZE} />}
      title={t("mcp.approval.title")}
      summary={`${payload.server} · ${payload.tool}`}
      summaryClassName="font-mono"
      status="waiting"
      deadline={chip}
      timeoutCategory={timing.category}
      actions={
        <>
          {allows.map((decision, index) => {
            const confirming = decision === DECISION.ALWAYS_SERVER && confirmServer;
            return (
              <button
                key={decision}
                type="button"
                onClick={() => onChoice(decision)}
                className={
                  index === 0 || confirming ? CHAT_BUTTON_PRIMARY_CLASS : CHAT_BUTTON_SOFT_CLASS
                }
              >
                {confirming
                  ? t("mcp.approval.choice.alwaysServerConfirm")
                  : t(DECISION_LABEL_KEY[decision])}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => submit(DECISION.DENY)}
            className={CHAT_BUTTON_GHOST_CLASS}
          >
            {t(DECISION_LABEL_KEY.deny)}
          </button>
          {!noteOpen && (
            <button
              type="button"
              onClick={() => setNoteOpen(true)}
              className="text-micro text-fg-muted hover:text-fg-secondary hover:underline"
            >
              {t("mcp.approval.addNote")}
            </button>
          )}
        </>
      }
    >
      <div className="grid gap-1.5 px-4 py-2">
        <div className={ROW_CLASS}>
          <span>{t("mcp.approval.server")}</span>
          <span className={CHAT_CODE_TAG_CLASS}>{payload.server}</span>
          {payload.scope && <span>{t(`skills:mcp.scope.${payload.scope}`)}</span>}
        </div>
        <div className={ROW_CLASS}>
          <span>{t("mcp.approval.tool")}</span>
          <span className={CHAT_CODE_TAG_CLASS}>{payload.tool}</span>
          {payload.title && <span className="text-fg-secondary">{payload.title}</span>}
        </div>
        {flags.length > 0 && (
          <div className={ROW_CLASS}>
            <span>{t("mcp.approval.annotations")}</span>
            <McpAnnotationBadges flags={flags} selfReported={payload.annotationsSelfReported} />
          </div>
        )}
        {payload.destination && (
          <div className={ROW_CLASS}>
            <span>{t("mcp.approval.destination")}</span>
            <span className={CHAT_CODE_TAG_CLASS}>{payload.destination}</span>
          </div>
        )}
        {payload.requiresUserInteraction && (
          <p className="text-caption text-warning">{t("mcp.approval.requiresInteraction")}</p>
        )}
        {payload.askReason && (
          <p className="text-caption text-fg-secondary" data-testid="mcp-approval-ask-reason">
            {t(MCP_ASK_REASON_I18N[payload.askReason])}
          </p>
        )}
        {payload.changedDiff !== null && (
          <InlineAlert tone="warning" icon={<AlertTriangle size={MCP_TOOL_CARD_ICON_SIZE} />}>
            <div className="space-y-1" data-testid="mcp-approval-diff">
              <p>{t("mcp.approval.changed")}</p>
              <McpToolDiff
                previous={payload.changedDiff.previous}
                current={payload.changedDiff.current}
              />
            </div>
          </InlineAlert>
        )}
        <div>
          <button
            type="button"
            onClick={() => setShowParams((v) => !v)}
            className="text-micro text-fg-muted hover:text-fg-secondary hover:underline"
          >
            {showParams ? t("permission.hideParams") : t("permission.viewParams")}
          </button>
          {showParams && (
            <pre
              data-testid="mcp-approval-params"
              className={`${CHAT_INSET_CLASS} mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all px-3 py-2 font-mono text-caption text-fg-secondary`}
            >
              {stableJson(toolInput)}
            </pre>
          )}
        </div>
        {confirmServer && (
          <InlineAlert tone="warning" icon={<AlertTriangle size={MCP_TOOL_CARD_ICON_SIZE} />}>
            {t(ALWAYS_SERVER_CONFIRM_KEY, { server: payload.server })}
          </InlineAlert>
        )}
        {noteOpen && (
          <textarea
            aria-label={t("mcp.approval.notePlaceholder")}
            placeholder={t("mcp.approval.notePlaceholder")}
            value={note}
            maxLength={APPROVAL_NOTE_MAX_CHARS}
            rows={NOTE_ROWS}
            onChange={(e) => setNote(e.target.value)}
            className={`${CHAT_FIELD_CLASS} resize-none`}
          />
        )}
      </div>
    </DecisionCard>
  );
}
