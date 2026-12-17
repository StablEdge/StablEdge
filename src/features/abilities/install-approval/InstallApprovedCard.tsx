import type { ReactNode } from "react";
import { TEST_ID_APPROVED_CARD } from "./constants";
import { InstallItem } from "./InstallApprovalCard";
import type { InstallApprovalPayload } from "./installApprovalPayload";

/**
 * 安装审批卡批准之后，结局行展开看到的内容（统一卡片 S4）：条目照旧列出，下面接调用方给的
 * 「下一步」（MCP 是信任并启用、选择免确认的工具，设计稿 ② / ③）。卡头、状态标签由结局行给。
 */
export function InstallApprovedDetail({
  payload,
  followUp,
}: {
  payload: InstallApprovalPayload;
  followUp?: ReactNode;
}) {
  return (
    <div data-testid={TEST_ID_APPROVED_CARD}>
      <div className="grid gap-3 px-4 py-2">
        {payload.items.map((item) => (
          <InstallItem key={item.name} item={item} />
        ))}
      </div>
      {followUp}
    </div>
  );
}
