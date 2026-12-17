/**
 * 设置 › 项目 / 已归档对话的行菜单项（设计稿 §3.2）。
 *
 * - 已归档项目：恢复到侧栏 / 在资源管理器中显示 ─ 删除项目…
 * - 使用中项目：打开项目 / 归档 / 在资源管理器中显示 ─ 删除项目…；有对话在跑时「归档」置灰。
 * - 已归档对话：恢复 ─ 彻底删除…
 *
 * 只有本机项目能「在资源管理器中显示」，远端和联调组不给这一项。
 */
import { createElement } from "react";
import type { TFunction } from "i18next";
import { Archive, FolderOpen, MessageSquare, RotateCcw, Trash2 } from "../../../../shared/ui/icons";
import { WORKSPACE_KIND_LOCAL } from "../../../../components/Layout/workspaceSidebar/constants";
import { MENU_ICON_SIZE } from "./constants";
import type { RowMenuEntry } from "./RowMenu";

export interface ProjectMenuActions {
  open: () => void;
  archive: () => void;
  restore: () => void;
  reveal: () => void;
  remove: () => void;
}

const icon = (component: typeof Archive) => createElement(component, { size: MENU_ICON_SIZE });

export function projectMenuEntries(
  t: TFunction,
  options: { archived: boolean; kind: string; runningCount: number },
  actions: ProjectMenuActions,
): RowMenuEntry[] {
  const reveal: RowMenuEntry[] =
    options.kind === WORKSPACE_KIND_LOCAL
      ? [
          {
            key: "reveal",
            icon: icon(FolderOpen),
            label: t("projects.menu.reveal"),
            onSelect: actions.reveal,
          },
        ]
      : [];
  const remove: RowMenuEntry = {
    key: "delete",
    icon: icon(Trash2),
    label: t("projects.menu.delete"),
    onSelect: actions.remove,
    danger: true,
  };
  if (options.archived) {
    return [
      {
        key: "restore",
        icon: icon(RotateCcw),
        label: t("projects.menu.restore"),
        onSelect: actions.restore,
      },
      ...reveal,
      null,
      remove,
    ];
  }
  const running = options.runningCount > 0;
  return [
    {
      key: "open",
      icon: icon(MessageSquare),
      label: t("projects.menu.open"),
      onSelect: actions.open,
    },
    {
      key: "archive",
      icon: icon(Archive),
      label: t("projects.menu.archive"),
      onSelect: actions.archive,
      disabled: running,
      title: running
        ? t("projects.notice.archiveRunning", { count: options.runningCount })
        : undefined,
    },
    ...reveal,
    null,
    remove,
  ];
}

export function archivedThreadMenuEntries(
  t: TFunction,
  actions: { restore: () => void; purge: () => void },
): RowMenuEntry[] {
  return [
    {
      key: "restore",
      icon: icon(RotateCcw),
      label: t("projects.threads.restore"),
      onSelect: actions.restore,
    },
    null,
    {
      key: "purge",
      icon: icon(Trash2),
      label: t("projects.threads.purge"),
      onSelect: actions.purge,
      danger: true,
    },
  ];
}
