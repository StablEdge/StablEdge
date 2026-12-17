import { SCHEDULE_CREATE_TOOL } from "./constants";
import { scheduleCardOf, type ScheduleCard } from "./scheduleCard";

/** 只放行一次：登记定时项不进「本会话全部允许」（sidecar 也标了 `approval_scope=single_call`）。 */
export const SCHEDULE_APPROVAL_SCOPE = "once";

/**
 * 审批注册表认定时确认卡用：`schedule_create`（按审批 kind 或工具名）且卡片元数据解析得出
 * （card_version=1）时返回卡片元数据，否则 null，由通用确认卡兜底。
 */
export function scheduleApprovalOf(
  kind: string | undefined,
  toolName: string | undefined,
  toolInput: unknown,
): ScheduleCard | null {
  if (kind !== SCHEDULE_CREATE_TOOL && toolName !== SCHEDULE_CREATE_TOOL) return null;
  return scheduleCardOf(toolInput);
}
