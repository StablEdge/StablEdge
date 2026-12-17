import { useTranslation } from "react-i18next";
import { TriangleAlert } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { TEAM_MICRO_ICON_SIZE } from "./constants";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { useMissingLines } from "./teamTransferText";

/** 角色卡上的「缺失能力」标记：导入时本机缺了能力、还没在编辑器里保存过。 */
export function ImportMissingBadge({ roleId }: { roleId: string }) {
  const { t } = useTranslation("pages");
  const missing = useTeamLibraryStore((state) => state.importMissing[roleId]);
  if (!missing) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-micro text-warning">
      <TriangleAlert size={TEAM_MICRO_ICON_SIZE} />
      {t("agentTeam.transfer.missingTitle")}
    </span>
  );
}

/** 角色编辑器工具区上方的提示：导入时缺了哪些，装好后可以重新勾选。 */
export function ImportMissingNotice({ roleId }: { roleId: string }) {
  const { t } = useTranslation("pages");
  const missingLines = useMissingLines();
  const missing = useTeamLibraryStore((state) => state.importMissing[roleId]);
  if (!missing) return null;
  return (
    <InlineAlert tone="warning">
      <span className="block">{t("agentTeam.transfer.missingHint")}</span>
      {missingLines(missing).map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    </InlineAlert>
  );
}
