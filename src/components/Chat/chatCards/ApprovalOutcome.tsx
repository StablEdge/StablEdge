import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DecisionOutcomeRow,
  decisionOutcomeKey,
  type DecisionKind,
} from "../../../features/chat/decision-card";
import {
  InstallApprovedDetail,
  approvedMcpInstallOf,
  type InstallApprovalPayload,
} from "../../../features/abilities/install-approval";
import { McpInstallFollowUp } from "../../../features/abilities/mcp/chat";
import type { ApprovalCardInput } from "./approvalInput";
import { approvalSubject, type ApprovalLabels } from "./approvalLabels";

const NAMES_SEPARATOR = ", ";
export const APPROVAL_OUTCOME_TEST_ID = "tool-permission-outcome";

/**
 * 安装 MCP 批准后（用户 11-17 定）：结局行默认展开，列出条目并接「信任并启用」；
 * 每个服务器的下一步都做完后自动收起一次。之后用户再展开就不再自动收。
 */
function McpInstallOutcome({ payload, title }: { payload: InstallApprovalPayload; title: string }) {
  const names = payload.items.map((item) => item.name);
  const namesKey = names.join("\n");
  const [open, setOpen] = useState(true);
  const done = useRef(new Set<string>());
  const autoClosed = useRef(false);
  const onDone = useCallback(
    (name: string) => {
      if (autoClosed.current) return;
      done.current.add(name);
      if (namesKey.split("\n").every((item) => done.current.has(item))) {
        autoClosed.current = true;
        setOpen(false);
      }
    },
    [namesKey],
  );
  const followUp = names.map((name) => (
    <McpInstallFollowUp key={name} serverName={name} onDone={onDone} />
  ));
  return (
    <DecisionOutcomeRow
      testId={APPROVAL_OUTCOME_TEST_ID}
      status="approved"
      title={title}
      summary={names.join(NAMES_SEPARATOR)}
      open={open}
      onOpenChange={setOpen}
    >
      <InstallApprovedDetail payload={payload} followUp={followUp} />
    </DecisionOutcomeRow>
  );
}

/**
 * 审批卡结束后的结局行（统一卡片 S4）：「执行命令 npm run build · 已允许」，原位留一行，
 * 可展开看当时的正文；工具行末尾的 ✓ 照留。只有安装 MCP 默认展开，其余默认收起。
 * 过期另有说明卡（决定没送达），不走这里。
 */
export function ApprovalOutcome({
  entry,
  input,
  labels,
  status,
}: {
  entry: DecisionKind<ApprovalCardInput>;
  input: ApprovalCardInput;
  labels: ApprovalLabels;
  status: "approved" | "rejected";
}) {
  const { t } = useTranslation("chat");
  const title = t(decisionOutcomeKey(entry, input));
  const mcpInstall = approvedMcpInstallOf(input.status, input.kind, input.toolInput);
  if (mcpInstall) return <McpInstallOutcome payload={mcpInstall} title={title} />;
  const Detail = entry.Detail ?? entry.Body;
  // 专用卡的摘要由注册表给（服务器 · 工具、条目名、定时标题）；通用卡沿用卡头那一句。
  const special = entry.Card !== undefined;
  const subject = approvalSubject(entry, input, labels);
  return (
    <DecisionOutcomeRow
      testId={APPROVAL_OUTCOME_TEST_ID}
      status={status}
      title={title}
      summary={special ? entry.summary(input) : subject.text}
      summaryClassName={special ? undefined : subject.className}
    >
      {Detail ? <Detail input={input} /> : undefined}
    </DecisionOutcomeRow>
  );
}
