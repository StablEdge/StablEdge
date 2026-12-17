import { useTranslation } from "react-i18next";
import { useToolLabel } from "../../entities/tool-label";
import { CommandError } from "../../platform/invoke";
import { teamErrorKeyOf } from "./teamErrors";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { TeamTransferError } from "./teamTransferFormat";
import type { RoleImportMissing } from "./types";

const LIST_SEPARATOR = ", ";

/** 导入导出失败的一句话：文件问题按提示键，宿主拒绝按团队错误码，其余带上原始原因。 */
export function useTransferErrorText(): (error: unknown) => string {
  const { t } = useTranslation("pages");
  const policy = useTeamLibraryStore((state) => state.policy);
  const limits = { maxPeople: policy?.maxPeople, minMembers: policy?.minMembers };
  return (error) => {
    if (error instanceof TeamTransferError) return t(error.i18nKey, { ...limits, ...error.params });
    const teamKey = CommandError.is(error) ? teamErrorKeyOf(error.code) : undefined;
    if (teamKey) return t(teamKey, limits);
    return t("agentTeam.transfer.error.io", {
      error: error instanceof Error ? error.message : String(error),
    });
  };
}

/** 一个角色导入时缺的能力，逐条写出：工具、模型。 */
export function useMissingLines(): (missing: RoleImportMissing) => string[] {
  const { t } = useTranslation("pages");
  const toolName = useToolLabel();
  return (missing) => [
    ...(missing.tools.length > 0
      ? [
          t("agentTeam.transfer.missingTools", {
            tools: missing.tools.map((tool) => toolName(tool) || tool).join(LIST_SEPARATOR),
          }),
        ]
      : []),
    ...(missing.model ? [t("agentTeam.transfer.missingModel", { model: missing.model })] : []),
  ];
}
