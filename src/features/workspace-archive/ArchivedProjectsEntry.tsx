/** 侧栏项目列表末尾的「已归档 N 个项目 ›」入口：跳到「设置 › 项目」；N 为 0 时不显示。 */
import { useTranslation } from "react-i18next";
import { Archive, ChevronRight } from "../../shared/ui/icons";
import { SIDEBAR_ROW_ICON_SIZE } from "../../components/Layout/workspaceSidebar/rowGeometry";
import { openArchivedProjectsSettings } from "./archiveActions";
import { ARCHIVED_ENTRY_CLASS } from "./constants";

const CHEVRON_SIZE = 12;

export function ArchivedProjectsEntry({ count }: { count: number }) {
  const { t } = useTranslation("workspace");
  if (count <= 0) return null;
  return (
    <button
      type="button"
      data-testid="sidebar-archived-entry"
      className={ARCHIVED_ENTRY_CLASS}
      onClick={openArchivedProjectsSettings}
    >
      <span className="flex w-sidebar-icon-cell shrink-0 justify-center">
        <Archive size={SIDEBAR_ROW_ICON_SIZE} aria-hidden="true" />
      </span>
      <span className="truncate">{t("sidebar.archivedProjects", { count })}</span>
      <ChevronRight size={CHEVRON_SIZE} aria-hidden="true" className="ml-auto shrink-0" />
    </button>
  );
}
