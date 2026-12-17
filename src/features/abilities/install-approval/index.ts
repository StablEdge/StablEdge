/** 对话侧引用安装审批卡（mcp_install / cli_install 共用）的唯一入口。 */
import {
  APPROVAL_KIND_ABILITY_INSTALL,
  I18N_INVALID_TITLE,
  I18N_TITLE_PREFIX,
  SUBJECT_MCP,
} from "./constants";
import { parseInstallApproval, type InstallApprovalPayload } from "./installApprovalPayload";

export { InstallApprovalCard } from "./InstallApprovalCard";
export { InstallApprovedDetail } from "./InstallApprovedCard";
export { InstallPayloadInvalidCard } from "./InstallPayloadInvalidCard";
export { APPROVAL_KIND_ABILITY_INSTALL };
/** 审批注册表登记安装卡时用的卡头标题键（`I18N_TITLE_PREFIX` 后接 subject）。 */
export {
  I18N_INVALID_TITLE as INSTALL_INVALID_TITLE_KEY,
  I18N_TITLE_PREFIX as INSTALL_TITLE_KEY_PREFIX,
};
export type { InstallApprovalPayload };

/** 确认卡是安装审批卡且载荷完整时返回载荷；否则 null（走通用确认卡）。 */
export function installApprovalOf(
  kind: string | undefined,
  toolInput: unknown,
): InstallApprovalPayload | null {
  return kind === APPROVAL_KIND_ABILITY_INSTALL ? parseInstallApproval(toolInput) : null;
}

/**
 * 批准后结局行默认展开的安装卡（安装 MCP：下面接「信任并启用」）。返回载荷，否则 null。
 * 确认卡分派和「执行过程」折叠都按它判断：折进去就没人看得到下一步了。
 */
export function approvedMcpInstallOf(
  status: string,
  kind: string | undefined,
  toolInput: unknown,
): InstallApprovalPayload | null {
  if (status !== "approved") return null;
  const payload = installApprovalOf(kind, toolInput);
  return payload?.subject === SUBJECT_MCP ? payload : null;
}
