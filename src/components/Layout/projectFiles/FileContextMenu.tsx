import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AppWindow,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleDot,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Link,
  MessageSquarePlus,
  MessagesSquare,
  Pencil,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
  type LucideIcon,
} from "../../../shared/ui/icons";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_WIDE_WIDTH_CLASS,
  CONTEXT_MENU_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../../shared/ui/overlay";
import { useComposerInsertRegistry } from "../../../features/chat/composerInsert";
import {
  agentCommitFromTree,
  useHasChangesUnder,
} from "../../../features/git-actions/treeCommitAssist";
import {
  SYSTEM_APP_ICON_KIND,
  usePathIcon,
  useSystemAppIcon,
} from "../../../features/app-open/appIcons";
import { MenuEntryIcon } from "../../../features/app-open/MenuEntryIcon";
import { useFileTreeOpenWithEntries } from "../../../features/open-with/useFileTreeOpenWithEntries";
import { parentDir, revealMenuLabelKey, supportsSystemFileClipboard } from "./fileActions";
import type { FileMenuHandlers } from "./fileMenuHandlers";
import { shortcutLabel, type FileTreeShortcut } from "./fileTreeShortcuts";
import type { FileMenuState } from "./useFileContextMenu";

export type { FileMenuHandlers } from "./fileMenuHandlers";

interface MenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  /** 真实应用图标（关联程序 / 资源管理器 / 终端），有值时优先于图标表。 */
  iconSrc?: string;
  /** 内置品牌图标（内联 SVG），优先于 `iconSrc`。 */
  iconHtml?: string | null;
  shortcut?: FileTreeShortcut;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
}

const FILE_MENU_ICON_SIZE = 14;

/** 菜单项 id → 图标；与 `groups` 里的 id 对应，缺省用圆点。 */
const FILE_MENU_ICONS: Record<string, LucideIcon> = {
  newFile: FilePlus,
  newFolder: FolderPlus,
  openInTerminal: SquareTerminal,
  addToChat: MessageSquarePlus,
  addToNewChat: MessagesSquare,
  agentCommitToComposer: Sparkles,
  agentCommitToNew: Sparkles,
  findInFolder: Search,
  cut: Scissors,
  copy: Copy,
  paste: ClipboardPaste,
  download: Download,
  open: AppWindow,
  reveal: FolderOpen,
  copyToSystemClipboard: ClipboardCopy,
  copyPath: Link,
  copyRelativePath: Link,
  rename: Pencil,
  delete: Trash2,
  refresh: RefreshCw,
  expandAll: ChevronsUpDown,
  collapseAll: ChevronsDownUp,
};

const FILE_MENU_FALLBACK_ICON = CircleDot;

/**
 * 文件树右键菜单，分组与快捷键对齐 VS Code 资源管理器。
 *
 * - 右键的项在多选集合里时，剪切 / 复制 / 删除 / 下载 / 添加到对话作用于整组。
 * - SSH 远程（`remote`）：没有本机文件，去掉系统程序打开 / 资源管理器 / 系统剪贴板，
 *   改为「下载...」到本机。
 */
export function FileContextMenu({
  menu,
  canPaste,
  remote = false,
  selectedPaths = [],
  menuRef,
  closeMenu,
  handlers,
}: {
  menu: FileMenuState;
  canPaste: boolean;
  remote?: boolean;
  selectedPaths?: string[];
  menuRef: React.RefObject<HTMLDivElement | null>;
  closeMenu: () => void;
  handlers: FileMenuHandlers;
}) {
  const { t } = useTranslation("workspace");
  const { target } = menu;
  const isEmpty = target.kind === "empty";
  // 远程路径没有本机图标；空处右键也不取默认程序。
  const pathIcon = usePathIcon(remote || isEmpty ? null : target.path);
  const explorerIcon = useSystemAppIcon(SYSTEM_APP_ICON_KIND.EXPLORER);
  const terminalIcon = useSystemAppIcon(SYSTEM_APP_ICON_KIND.TERMINAL);
  const isEntry = !isEmpty;
  const canSystemCopy = isEntry && !remote && supportsSystemFileClipboard();
  const containerDir = target.kind === "file" ? parentDir(target.path) : target.path;
  const paths =
    isEntry && selectedPaths.length > 1 && selectedPaths.includes(target.path)
      ? selectedPaths
      : [target.path];
  const multi = paths.length > 1;
  // 外部编辑器 + 插件编辑器 + 内置：与产物 / 对话菜单同一份探测与候选。
  const openWith = useFileTreeOpenWithEntries(
    target,
    isEntry && !multi && !remote,
    handlers.onOpenInEditor,
  );
  const hasChanges = useHasChangesUnder(isEntry ? paths : []);
  const hasComposer = useComposerInsertRegistry((s) => Object.keys(s.ids).length > 0);

  const groups: Array<Array<MenuItem | false>> = [
    [
      !multi &&
        target.kind !== "file" && {
          id: "newFile",
          label: t("files.menu.newFile"),
          run: () => handlers.onNewFile(target.path),
        },
      !multi &&
        target.kind !== "file" && {
          id: "newFolder",
          label: t("files.menu.newFolder"),
          run: () => handlers.onNewFolder(target.path),
        },
      !multi && {
        id: "openInTerminal",
        label: t("files.menu.openInTerminal"),
        iconSrc: terminalIcon ?? undefined,
        run: () => handlers.onOpenInTerminal(containerDir),
      },
    ],
    [
      isEntry && {
        id: "addToChat",
        label: t("files.menu.addToChat"),
        run: () => handlers.onAddToChat(paths),
      },
      isEntry && {
        id: "addToNewChat",
        label: t("files.menu.addToNewChat"),
        run: () => handlers.onAddToNewChat(paths),
      },
    ],
    [
      hasChanges && {
        id: "agentCommitToComposer",
        label: t("files.menu.agentCommitToComposer"),
        disabled: !hasComposer,
        run: () => agentCommitFromTree(paths, "compose"),
      },
      hasChanges && {
        id: "agentCommitToNew",
        label: t("files.menu.agentCommitToNew"),
        run: () => agentCommitFromTree(paths, "new"),
      },
    ],
    [
      !multi &&
        target.kind !== "file" && {
          id: "findInFolder",
          label: t("files.menu.findInFolder"),
          shortcut: "findInFolder",
          run: () => handlers.onFindInFolder(target.path),
        },
    ],
    [
      isEntry && {
        id: "cut",
        label: t("files.menu.cut"),
        shortcut: "cut",
        run: () => handlers.onCut(paths),
      },
      isEntry && {
        id: "copy",
        label: t("files.menu.copy"),
        shortcut: "copy",
        run: () => handlers.onCopy(paths),
      },
      !multi && {
        id: "paste",
        label: t("files.menu.paste"),
        shortcut: "paste",
        disabled: !canPaste,
        run: () => handlers.onPaste(target),
      },
    ],
    remote
      ? [
          isEntry && {
            id: "download",
            label: t("files.menu.download"),
            run: () => handlers.onDownload(paths),
          },
        ]
      : [
          !multi &&
            target.kind === "file" && {
              id: "open",
              label: t("files.menu.openExternal"),
              iconSrc: pathIcon ?? undefined,
              run: () => handlers.onOpen(target.path),
            },
          !multi && {
            id: "reveal",
            label: t(revealMenuLabelKey()),
            iconSrc: explorerIcon ?? undefined,
            run: () => handlers.onReveal(target.path),
          },
        ],
    openWith,
    [
      canSystemCopy &&
        !multi && {
          id: "copyToSystemClipboard",
          label: t("files.menu.copyToSystemClipboard"),
          run: () => handlers.onCopyToSystemClipboard(target.path),
        },
      isEntry &&
        !multi && {
          id: "copyPath",
          label: t("files.menu.copyPath"),
          shortcut: "copyPath",
          run: () => handlers.onCopyAbsPath(target.path),
        },
      isEntry &&
        !multi && {
          id: "copyRelativePath",
          label: t("files.menu.copyRelativePath"),
          shortcut: "copyRelativePath",
          run: () => handlers.onCopyRelPath(target.path),
        },
    ],
    [
      isEntry &&
        !multi && {
          id: "rename",
          label: t("files.menu.rename"),
          shortcut: "rename",
          run: () => handlers.onRename(target.path),
        },
      isEntry && {
        id: "delete",
        label: t("files.menu.deletePermanently"),
        shortcut: "delete",
        danger: true,
        run: () => handlers.onDelete(paths),
      },
    ],
    [
      isEmpty && {
        id: "refresh",
        label: t("files.menu.refresh"),
        run: () => handlers.onRefresh(target.path),
      },
      target.kind !== "file" && {
        id: "expandAll",
        label: t("files.menu.expandAll"),
        run: handlers.onExpandAll,
      },
      target.kind !== "file" && {
        id: "collapseAll",
        label: t("files.menu.collapseAll"),
        run: handlers.onCollapseAll,
      },
    ],
  ];
  const visible = groups
    .map((group) => group.filter((item): item is MenuItem => Boolean(item)))
    .filter((group) => group.length > 0);

  const renderItem = (item: MenuItem): ReactNode => (
    <button
      key={item.id}
      type="button"
      role="menuitem"
      data-menu-item={item.id}
      disabled={item.disabled}
      onClick={() => {
        item.run();
        closeMenu();
      }}
      className={contextMenuItemClass({ danger: item.danger })}
    >
      <MenuEntryIcon
        icon={item.icon ?? FILE_MENU_ICONS[item.id] ?? FILE_MENU_FALLBACK_ICON}
        iconHtml={item.iconHtml}
        iconSrc={item.iconSrc}
        size={FILE_MENU_ICON_SIZE}
      />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.shortcut && (
        <span className="ml-8 shrink-0 text-caption text-fg-subtle">
          {shortcutLabel(item.shortcut)}
        </span>
      )}
    </button>
  );

  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) closeMenu();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      panelRef={menuRef}
      className={`${CONTEXT_MENU_Z_CLASS} ${CONTEXT_MENU_WIDE_WIDTH_CLASS}`}
    >
      {visible.map((group, index) => (
        <Fragment key={group[0].id}>
          {index > 0 && <div className={CONTEXT_MENU_DIVIDER_CLASS} />}
          {group.map(renderItem)}
        </Fragment>
      ))}
    </ContextMenuShell>
  );
}
