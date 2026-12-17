import { useTranslation } from "react-i18next";
import { TriangleAlert } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SessionOriginBanner } from "../../../components/Chat/chatCards/SessionOriginNotice";
import { parseSessionOrigin } from "../../../components/Chat/chatCards/sessionOrigin";
import {
  DecisionCard,
  useApprovalDeadlineChip,
  type ApprovalTiming,
} from "../../chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_INSET_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import {
  I18N_DENY,
  I18N_INVALID_HINT,
  I18N_INVALID_TITLE,
  INSTALL_APPROVAL_SCOPE,
  INSTALL_CARD_ICON_SIZE,
  INSTALL_TAG_WRAP_CLASS,
  TEST_ID_INVALID_CARD,
  TEST_ID_INVALID_RAW,
} from "./constants";
import type { InstallApprovalScope } from "./InstallApprovalCard";
import { toVisibleText } from "./visibleText";

const RAW_CLASS = `${CHAT_INSET_CLASS} ${INSTALL_TAG_WRAP_CLASS} max-h-[60vh] overflow-auto px-3 py-2 font-mono text-caption text-fg-secondary`;

function rawText(toolInput: Record<string, unknown>): string {
  try {
    return JSON.stringify(toolInput, null, 2) ?? String(toolInput);
  } catch {
    return String(toolInput);
  }
}

/**
 * kind 是安装审批卡、载荷却解析不出来时的兜底卡（Q359）。看不清要装什么就不能放行：
 * 只给「拒绝」，并把原始载荷完整展开（不截断、不折叠，不可见字符转成 `\uXXXX`）。
 */
export function InstallPayloadInvalidCard({
  toolInput,
  timing,
  onApprove,
}: {
  toolInput: Record<string, unknown>;
  timing: ApprovalTiming;
  onApprove: (approved: boolean, scope: InstallApprovalScope) => void;
}) {
  const { t } = useTranslation("chat");
  const chip = useApprovalDeadlineChip(timing);
  return (
    <DecisionCard
      testId={TEST_ID_INVALID_CARD}
      icon={<TriangleAlert size={CHAT_BLOCK_ICON_SIZE} />}
      title={t(I18N_INVALID_TITLE)}
      status="waiting"
      deadline={chip}
      timeoutCategory={timing.category}
      actions={
        <button
          type="button"
          onClick={() => onApprove(false, INSTALL_APPROVAL_SCOPE)}
          className={CHAT_BUTTON_GHOST_CLASS}
        >
          {t(I18N_DENY)}
        </button>
      }
    >
      <SessionOriginBanner origin={parseSessionOrigin(toolInput)} />
      <div className="grid gap-2 px-4 py-2">
        <InlineAlert tone="danger" icon={<TriangleAlert size={INSTALL_CARD_ICON_SIZE} />}>
          {t(I18N_INVALID_HINT)}
        </InlineAlert>
        <pre data-testid={TEST_ID_INVALID_RAW} className={RAW_CLASS}>
          {toVisibleText(rawText(toolInput))}
        </pre>
      </div>
    </DecisionCard>
  );
}
