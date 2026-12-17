import type { MouseEvent } from "react";
import { MoreHorizontal } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_SSH,
} from "../../../../components/Layout/workspaceSidebar/constants";
import { workspaceKindIcon } from "../../../../components/Layout/workspaceSidebar/workspaceKindIcon";
import {
  ARCHIVED_TAG_CLASS,
  KIND_TAG_CLASS,
  PROJECT_GRID_CLASS,
  PROJECT_MORE_BUTTON_CLASS,
  PROJECT_NUM_CLASS,
  PROJECT_PATH_CLASS,
  PROJECT_ROW_CLASS,
  PROJECT_ROW_ICON_CLASS,
  PROJECT_SUBTEXT_CLASS,
  PROJECT_WHEN_CLASS,
  ROW_ICON_SIZE,
} from "./constants";
import { formatShortDate, isProjectArchived, type ProjectRowModel } from "./projectsModel";

function kindTagKey(kind: string): string | null {
  if (kind === WORKSPACE_KIND_SSH) return "projects.list.kindSsh";
  if (kind === WORKSPACE_KIND_COMPOSITE) return "projects.list.kindComposite";
  return null;
}

/** 设置 › 项目里的一行：名称（类型图标、已归档 / SSH 小签）、路径、对话数、最近使用、⋯。 */
export function ProjectRow({
  row,
  menuOpen,
  onContextMenu,
  onMore,
}: {
  row: ProjectRowModel;
  menuOpen: boolean;
  onContextMenu: (event: MouseEvent) => void;
  onMore: (button: HTMLElement) => void;
}) {
  const { t } = useTranslation("settings");
  const { project, threadCount } = row;
  const archived = isProjectArchived(project);
  const Icon = workspaceKindIcon(project.kind);
  const kindTag = kindTagKey(project.kind);

  return (
    <div
      role="row"
      data-testid="project-row"
      data-project-uuid={project.uuid}
      data-menu-open={menuOpen}
      onContextMenu={onContextMenu}
      className={`${PROJECT_GRID_CLASS} ${PROJECT_ROW_CLASS}`}
    >
      <div role="cell" className="flex min-w-0 items-center gap-2">
        <span className={PROJECT_ROW_ICON_CLASS}>
          <Icon size={ROW_ICON_SIZE} />
        </span>
        <span className="min-w-0">
          <span
            className={`block truncate ${archived ? "text-fg-secondary" : "text-fg"}`}
            title={project.name}
          >
            {project.name}
          </span>
          {archived ? (
            <span className={PROJECT_SUBTEXT_CLASS}>
              {t("projects.list.archivedOn", { date: formatShortDate(project.archived_at) })}
            </span>
          ) : null}
        </span>
        {archived ? (
          <span className={ARCHIVED_TAG_CLASS}>{t("projects.list.archivedTag")}</span>
        ) : null}
        {kindTag ? <span className={KIND_TAG_CLASS}>{t(kindTag)}</span> : null}
      </div>
      <div role="cell" className={PROJECT_PATH_CLASS} title={project.path}>
        {project.path}
      </div>
      <div role="cell" className={PROJECT_NUM_CLASS}>
        {threadCount}
      </div>
      <div role="cell" className={PROJECT_WHEN_CLASS}>
        {formatShortDate(project.last_opened_at)}
      </div>
      <div role="cell" className="flex justify-end">
        <button
          type="button"
          aria-label={t("projects.list.more", { name: project.name })}
          title={t("projects.list.moreTitle")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => onMore(event.currentTarget)}
          className={PROJECT_MORE_BUTTON_CLASS}
        >
          <MoreHorizontal size={ROW_ICON_SIZE} />
        </button>
      </div>
    </div>
  );
}
