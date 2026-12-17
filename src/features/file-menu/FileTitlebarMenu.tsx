import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  CopyPlus,
  FolderOpen,
  FolderPlus,
  Settings,
  type LucideIcon,
} from "../../shared/ui/icons";
import type { WorkspaceInfo } from "../../generated/commands";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "../../components/Chat/dropdownStyles";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { ProjectCreationDialogs } from "../workspace-create/ProjectCreationDialogs";
import { useProjectCreation } from "../workspace-create/useProjectCreation";
import { FILE_MENU_I18N, FILE_MENU_TESTID } from "./constants";
import { pickAndOpenFile } from "./fileMenuActions";
import { openThreadInNewWindow } from "../multi-window/threadOwners";

const NO_WORKSPACES: WorkspaceInfo[] = [];

interface FileMenuItem {
  testId: string;
  labelKey: string;
  Icon: LucideIcon;
  onSelect: () => void;
  /** 在该项上方画一条分隔线。 */
  dividerBefore?: boolean;
}

export interface FileTitlebarMenuProps {
  /** 当前停在「设置」页（关于页除外）时高亮，沿用原「设置」按钮的高亮条件。 */
  menuHighlighted: boolean;
  onOpenSettings: () => void;
  /** 打开文件前切回对话页：文件在对话工作区的编辑器里打开。 */
  onShowChat: () => void;
}

/** 标题栏「文件」下拉：新建窗口 / 打开文件 / 新建项目 / 设置。 */
export function FileTitlebarMenu({
  menuHighlighted,
  onOpenSettings,
  onShowChat,
}: FileTitlebarMenuProps) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const projectCreation = useProjectCreation();
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces ?? NO_WORKSPACES);

  const closeThen = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  // 新增菜单项只在这里加一条。
  const items: FileMenuItem[] = [
    {
      testId: FILE_MENU_TESTID.NEW_WINDOW,
      labelKey: FILE_MENU_I18N.NEW_WINDOW,
      Icon: CopyPlus,
      // 空窗口：宿主按本窗口当前项目开，不带对话。
      onSelect: closeThen(() => void openThreadInNewWindow(null)),
    },
    {
      testId: FILE_MENU_TESTID.OPEN_FILE,
      labelKey: FILE_MENU_I18N.OPEN_FILE,
      Icon: FolderOpen,
      onSelect: closeThen(() => {
        void pickAndOpenFile().then((opened) => {
          if (opened) onShowChat();
        });
      }),
    },
    {
      testId: FILE_MENU_TESTID.NEW_PROJECT,
      labelKey: FILE_MENU_I18N.NEW_PROJECT,
      Icon: FolderPlus,
      onSelect: closeThen(projectCreation.openCreate),
    },
    {
      testId: FILE_MENU_TESTID.SETTINGS,
      labelKey: FILE_MENU_I18N.SETTINGS,
      Icon: Settings,
      onSelect: closeThen(onOpenSettings),
      dividerBefore: true,
    },
  ];

  const title = t(FILE_MENU_I18N.TITLE);

  return (
    <div data-window-control="true">
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        role="menu"
        offset={4}
        className={`z-[220] min-w-[11rem] max-w-[18rem] py-1 ${CHAT_DROPDOWN_PANEL}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            data-testid={FILE_MENU_TESTID.MENU}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={title}
            className={`inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-body font-medium transition-colors ${
              menuHighlighted || open
                ? "bg-surface-active text-sidebar-active"
                : "text-fg-muted hover:text-fg-secondary hover:bg-surface-hover"
            }`}
          >
            {title}
            <ChevronDown
              size={14}
              className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        {items.map(({ testId, labelKey, Icon, onSelect, dividerBefore }) => (
          <Fragment key={testId}>
            {dividerBefore && <div className="my-1 border-t border-line" role="separator" />}
            <button
              type="button"
              role="menuitem"
              data-testid={testId}
              onClick={onSelect}
              className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
            >
              <Icon size={15} className="shrink-0 text-fg-muted" />
              <span className="min-w-0 flex-1 truncate text-left">{t(labelKey)}</span>
            </button>
          </Fragment>
        ))}
      </DropdownShell>
      <ProjectCreationDialogs controller={projectCreation} workspaces={workspaces} />
    </div>
  );
}
