import { useMemo, useState } from "react";
import { MoreHorizontal } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { UndoToastHost } from "../../../../shared/ui/UndoToast";
import { useChatStore } from "../../../../stores/chatStore";
import { restoreThreads } from "../../../workspace-archive/archiveActions";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { SETTINGS_FOOTNOTE_CLASS, SETTINGS_TAB_CLASS } from "../../ui/settingsStyles";
import { settingsSearchTarget } from "../../ui/settingsSearchTarget";
import { PROJECTS_SETTINGS_PAGES } from "../../navigationProjectsPages";
import {
  buildArchivedThreads,
  restoreStillHidden,
  type ArchivedThreadRow,
} from "./archivedThreadsModel";
import {
  ARCHIVED_THREAD_GRID_CLASS,
  PROJECT_EMPTY_CLASS,
  PROJECT_HEAD_CLASS,
  PROJECT_LIST_CLASS,
  PROJECT_MORE_BUTTON_CLASS,
  PROJECT_ROW_CLASS,
  PROJECT_WHEN_CLASS,
  ROW_ICON_SIZE,
} from "./constants";
import { archivedThreadMenuEntries } from "./projectMenu";
import { formatShortDate, NO_PROJECTS } from "./projectsModel";
import { ProjectsToolbar } from "./ProjectsToolbar";
import { PurgeThreadDialog } from "./PurgeThreadDialog";
import { RowMenu } from "./RowMenu";
import { showProjectsToast } from "./useProjectActions";
import { useRowMenu } from "./useRowMenu";

/**
 * 设置 › 项目 › 已归档对话：自己归档过的对话，按归档时间倒序。行菜单：恢复 / 彻底删除…（二次确认）。
 * 随项目一起收起的对话不在这里，恢复项目即可。
 */
export function ArchivedThreadsTab() {
  const { t } = useTranslation("settings");
  const threads = useChatStore((s) => s.threads);
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces ?? NO_PROJECTS);
  const [query, setQuery] = useState("");
  const [pendingPurge, setPendingPurge] = useState<ArchivedThreadRow | null>(null);
  const rowMenu = useRowMenu();

  const rows = useMemo(
    () => buildArchivedThreads(threads, workspaces, query),
    [threads, workspaces, query],
  );
  const menuRow = rowMenu.menu
    ? (rows.find((row) => row.thread.id === rowMenu.menu?.key) ?? null)
    : null;

  /** 恢复走侧栏同一套动作（失败提示在里面）；成功提示由这里出，项目还归档着时要说明侧栏仍看不到。 */
  const restore = async (row: ArchivedThreadRow) => {
    if (!(await restoreThreads([row.thread.id], { silent: true }))) return;
    showProjectsToast(
      row.project && restoreStillHidden(row)
        ? t("projects.threads.restoredProjectArchived", {
            title: row.thread.title,
            project: row.project.name,
          })
        : t("projects.threads.restored", { title: row.thread.title }),
    );
  };

  const emptyText = query.trim()
    ? t("projects.threads.noMatch", { query: query.trim() })
    : t("projects.threads.empty");

  return (
    <div className={SETTINGS_TAB_CLASS} data-testid="settings-archived-threads">
      <div>
        <p className={`${SETTINGS_FOOTNOTE_CLASS} mb-3`}>{t("projects.threads.description")}</p>
        <ProjectsToolbar
          query={query}
          onQueryChange={setQuery}
          placeholder={t("projects.threads.searchPlaceholder")}
        />
        <div
          role="table"
          aria-label={t("nav.page.projects.archivedThreads")}
          className={PROJECT_LIST_CLASS}
          {...settingsSearchTarget(PROJECTS_SETTINGS_PAGES[1].search.map((key) => t(key)))}
        >
          <div role="row" className={`${ARCHIVED_THREAD_GRID_CLASS} ${PROJECT_HEAD_CLASS}`}>
            <span role="columnheader">{t("projects.threads.colTitle")}</span>
            <span role="columnheader">{t("projects.threads.colProject")}</span>
            <span role="columnheader" className="text-right">
              {t("projects.threads.colArchivedAt")}
            </span>
            <span />
          </div>
          {rows.length === 0 ? <div className={PROJECT_EMPTY_CLASS}>{emptyText}</div> : null}
          <div role="rowgroup">
            {rows.map((row) => (
              <div
                key={row.thread.id}
                role="row"
                data-testid="archived-thread-row"
                data-menu-open={rowMenu.menu?.key === row.thread.id}
                onContextMenu={(event) => rowMenu.openAtPointer(event, row.thread.id)}
                className={`${ARCHIVED_THREAD_GRID_CLASS} ${PROJECT_ROW_CLASS}`}
              >
                <span role="cell" className="truncate text-fg" title={row.thread.title}>
                  {row.thread.title}
                </span>
                <span role="cell" className="truncate text-caption text-fg-muted">
                  {row.project
                    ? restoreStillHidden(row)
                      ? t("projects.threads.projectArchived", { name: row.project.name })
                      : row.project.name
                    : t("projects.threads.noProject")}
                </span>
                <span role="cell" className={PROJECT_WHEN_CLASS}>
                  {formatShortDate(row.archivedAt)}
                </span>
                <span role="cell" className="flex justify-end">
                  <button
                    type="button"
                    aria-label={t("projects.list.more", { name: row.thread.title })}
                    title={t("projects.list.moreTitle")}
                    aria-haspopup="menu"
                    aria-expanded={rowMenu.menu?.key === row.thread.id}
                    onClick={(event) => rowMenu.openBelow(event.currentTarget, row.thread.id)}
                    className={PROJECT_MORE_BUTTON_CLASS}
                  >
                    <MoreHorizontal size={ROW_ICON_SIZE} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <UndoToastHost />
      <RowMenu
        anchor={menuRow ? (rowMenu.menu?.anchor ?? null) : null}
        entries={
          menuRow
            ? archivedThreadMenuEntries(t, {
                restore: () => void restore(menuRow),
                purge: () => setPendingPurge(menuRow),
              })
            : []
        }
        onClose={rowMenu.close}
      />
      {pendingPurge ? (
        <PurgeThreadDialog
          thread={pendingPurge.thread}
          onClose={() => setPendingPurge(null)}
          onPurged={() =>
            showProjectsToast(t("projects.threads.purged", { title: pendingPurge.thread.title }))
          }
        />
      ) : null}
    </div>
  );
}
