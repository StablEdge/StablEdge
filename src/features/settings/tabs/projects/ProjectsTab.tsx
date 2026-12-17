import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { UndoToastHost } from "../../../../shared/ui/UndoToast";
import { useChatStore } from "../../../../stores/chatStore";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { useRemoteTurnStore } from "../../../remote-control/remoteTurnStore";
import { DeleteProjectDialog, projectThreadStats } from "../../../workspace-delete";
import { SETTINGS_FOOTNOTE_CLASS, SETTINGS_TAB_CLASS } from "../../ui/settingsStyles";
import { settingsSearchTarget } from "../../ui/settingsSearchTarget";
import { PROJECTS_SETTINGS_PAGES } from "../../navigationProjectsPages";
import {
  PROJECT_EMPTY_CLASS,
  PROJECT_GRID_CLASS,
  PROJECT_HEAD_CLASS,
  PROJECT_LIST_CLASS,
  PROJECT_SECTION_CLASS,
} from "./constants";
import { projectMenuEntries } from "./projectMenu";
import { ProjectRow } from "./ProjectRow";
import { FilterSegment, ProjectsToolbar } from "./ProjectsToolbar";
import {
  buildProjectList,
  isProjectArchived,
  NO_PROJECTS,
  PROJECT_FILTERS,
  type ProjectEntry,
  type ProjectFilter,
  type ProjectRowModel,
} from "./projectsModel";
import { RowMenu } from "./RowMenu";
import { showProjectsToast, useProjectActions } from "./useProjectActions";
import { useRowMenu } from "./useRowMenu";

const FILTER_LABEL_KEYS: Record<ProjectFilter, string> = {
  all: "projects.filter.all",
  active: "projects.filter.active",
  archived: "projects.filter.archived",
};

/**
 * 设置 › 项目 › 项目（设计稿 §3.2）：登记过的全部项目，已归档的置顶成一节。右键或 ⋯ 弹行菜单：
 * 恢复 / 打开 / 归档 / 在资源管理器中显示 / 删除。有对话在跑的项目不能归档。
 */
export function ProjectsTab() {
  const { t } = useTranslation("settings");
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces ?? NO_PROJECTS);
  const threads = useChatStore((s) => s.threads);
  const streaming = useChatStore((s) => s.streamingByThread);
  const remoteBusy = useRemoteTurnStore((s) => s.busyThreads);
  const [filter, setFilter] = useState<ProjectFilter>("all");
  const [query, setQuery] = useState("");
  const actions = useProjectActions();
  const rowMenu = useRowMenu();

  const model = useMemo(
    () => buildProjectList(workspaces, threads, filter, query),
    [workspaces, threads, filter, query],
  );
  const menuProject = rowMenu.menu
    ? (workspaces.find((project) => project.uuid === rowMenu.menu?.key) ?? null)
    : null;

  const menuEntries = (project: ProjectEntry) =>
    projectMenuEntries(
      t,
      {
        archived: isProjectArchived(project),
        kind: project.kind,
        runningCount: projectThreadStats(threads, project.uuid, streaming, remoteBusy).running
          .length,
      },
      {
        open: () => actions.open(project),
        archive: () => void actions.archive(project),
        restore: () => void actions.restore(project),
        reveal: () => actions.reveal(project),
        remove: () => actions.setPendingDelete(project),
      },
    );

  const renderRows = (rows: readonly ProjectRowModel[]) => (
    <div role="rowgroup">
      {rows.map((row) => (
        <ProjectRow
          key={row.project.uuid}
          row={row}
          menuOpen={rowMenu.menu?.key === row.project.uuid}
          onContextMenu={(event) => rowMenu.openAtPointer(event, row.project.uuid)}
          onMore={(button) => rowMenu.openBelow(button, row.project.uuid)}
        />
      ))}
    </div>
  );

  const deleting = actions.pendingDelete;
  const empty = model.archived.length === 0 && model.active.length === 0;
  const emptyText = query.trim()
    ? t("projects.list.noMatch", { query: query.trim() })
    : filter === "archived"
      ? t("projects.list.emptyArchived")
      : t("projects.list.empty");

  return (
    <div className={SETTINGS_TAB_CLASS} data-testid="settings-projects">
      <div>
        <p className={`${SETTINGS_FOOTNOTE_CLASS} mb-3`}>{t("projects.list.description")}</p>
        <ProjectsToolbar
          query={query}
          onQueryChange={setQuery}
          placeholder={t("projects.list.searchPlaceholder")}
        >
          <FilterSegment
            value={filter}
            onChange={setFilter}
            ariaLabel={t("projects.filter.label")}
            options={PROJECT_FILTERS.map((value) => ({
              value,
              label: t(FILTER_LABEL_KEYS[value]),
              count: model.counts[value],
            }))}
          />
        </ProjectsToolbar>
        <div
          role="table"
          aria-label={t("nav.page.projects.list")}
          className={PROJECT_LIST_CLASS}
          {...settingsSearchTarget(PROJECTS_SETTINGS_PAGES[0].search.map((key) => t(key)))}
        >
          <div role="row" className={`${PROJECT_GRID_CLASS} ${PROJECT_HEAD_CLASS}`}>
            <span role="columnheader">{t("projects.list.colName")}</span>
            <span role="columnheader">{t("projects.list.colPath")}</span>
            <span role="columnheader" className="text-right">
              {t("projects.list.colThreads")}
            </span>
            <span role="columnheader" className="text-right">
              {t("projects.list.colLastUsed")}
            </span>
            <span />
          </div>
          {empty ? <div className={PROJECT_EMPTY_CLASS}>{emptyText}</div> : null}
          {model.archived.length > 0 ? (
            <section data-testid="projects-archived-section">
              <div className={PROJECT_SECTION_CLASS}>
                {t("projects.list.archivedSection", { count: model.archived.length })}
                <span className="ml-auto">{t("projects.list.archivedSectionHint")}</span>
              </div>
              {renderRows(model.archived)}
            </section>
          ) : null}
          {model.active.length > 0 ? (
            <section
              data-testid="projects-active-section"
              className={model.archived.length > 0 ? "border-t border-chat-divider" : undefined}
            >
              <div className={PROJECT_SECTION_CLASS}>
                {t("projects.list.activeSection", { count: model.active.length })}
              </div>
              {renderRows(model.active)}
            </section>
          ) : null}
        </div>
      </div>
      <UndoToastHost />
      <RowMenu
        anchor={menuProject ? (rowMenu.menu?.anchor ?? null) : null}
        entries={menuProject ? menuEntries(menuProject) : []}
        onClose={rowMenu.close}
      />
      {deleting ? (
        <DeleteProjectDialog
          workspace={deleting}
          onClose={() => actions.setPendingDelete(null)}
          onDeleted={(count) =>
            showProjectsToast(t("projects.notice.deleted", { name: deleting.name, count }))
          }
        />
      ) : null}
    </div>
  );
}
