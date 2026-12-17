import { useTranslation } from "react-i18next";
import {
  DecisionCard,
  decisionTitleKey,
  type DeadlineChipInput,
  type DecisionKind,
} from "../../../features/chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import { SessionOriginNotice } from "./SessionOriginNotice";
import type { ApprovalCardInput } from "./approvalInput";
import { approvalSubject, type ApprovalLabels } from "./approvalLabels";
import { approvalIcon } from "./approvalDecisionKinds";

/**
 * 通用确认卡：卡头、按钮统一，正文由注册表里那种卡的 `Body` 给（命令原文、记忆、知识库……）。
 * 按钮：只能单次作答的卡（`single_call`、规则提案）只给允许 / 拒绝；`approvalMode` 为 once 时
 * 不给单次允许、为 always 时不给按类别 / 本轮放行；类别不能被本轮买断时不给「本轮都允许」。
 */
export function GenericApprovalCard({
  entry,
  input,
  labels,
  deadline,
  singleCallOnly,
}: {
  entry: DecisionKind<ApprovalCardInput>;
  input: ApprovalCardInput;
  labels: ApprovalLabels;
  deadline: DeadlineChipInput | null;
  singleCallOnly: boolean;
}) {
  const { t } = useTranslation("chat");
  const { toolName, toolInput, subagentLabel, approvalMode, turnWideAllowed, onApprove } = input;
  const { scopeLabel } = labels;
  const subject = approvalSubject(entry, input, labels);
  const Body = entry.Body;
  const broad = !singleCallOnly && approvalMode !== "always";
  return (
    <DecisionCard
      testId="tool-permission-card"
      icon={approvalIcon(entry, input, CHAT_BLOCK_ICON_SIZE)}
      title={t(decisionTitleKey(entry, input))}
      summary={subject.text}
      summaryClassName={subject.className}
      status="waiting"
      deadline={deadline}
      source={subagentLabel ? t("question.source.subagent", { name: subagentLabel }) : undefined}
      timeoutCategory={input.timing.category}
      actions={
        <>
          {(singleCallOnly || approvalMode !== "once") && (
            <button onClick={() => onApprove(true, "once")} className={CHAT_BUTTON_PRIMARY_CLASS}>
              {t("permission.allow")}
            </button>
          )}
          {broad && (
            <button
              onClick={() => onApprove(true, "category")}
              title={t("permission.allowCategoryHint", { category: scopeLabel })}
              className={CHAT_BUTTON_SOFT_CLASS}
            >
              {t("permission.allowCategory", { category: scopeLabel })}
            </button>
          )}
          {broad && turnWideAllowed && (
            <button
              onClick={() => onApprove(true, "turn")}
              title={t("permission.allowTurnHint")}
              className={CHAT_BUTTON_SOFT_CLASS}
            >
              {t("permission.allowTurn")}
            </button>
          )}
          <button onClick={() => onApprove(false)} className={CHAT_BUTTON_GHOST_CLASS}>
            {t("permission.deny")}
          </button>
        </>
      }
    >
      <SessionOriginNotice toolName={toolName} toolInput={toolInput} />
      {Body && <Body input={input} />}
    </DecisionCard>
  );
}
