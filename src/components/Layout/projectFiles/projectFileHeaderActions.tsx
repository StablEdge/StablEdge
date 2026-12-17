import type { TFunction } from "i18next";
import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import { getModKeyLabel } from "../../../i18n/modKey";
import type { FileTreeColumnAction } from "./FileTreeColumnView";

const ACTION_ICON_SIZE = 14;
/** 刷新图标的笔画视觉上偏大，小一号才和其他图标齐。 */
const REFRESH_ICON_SIZE = 13;

interface ProjectFileHeaderActionOptions {
  t: TFunction<"workspace">;
  rootPath: string | null;
  isGlobal: boolean;
  /** 单选了可留版本的 Office 文件且有当前对话时才出「Office 版本」。 */
  canShowOfficeVersions: boolean;
  onOpenSearch: () => void;
  onOpenFolder: (path: string) => void;
  onOfficeVersions: () => void;
  onRefresh: () => void;
}

/**
 * 项目文件面板标题头的操作按钮。搜索常驻；打开目录、Office 版本、刷新是次要操作，
 * 窄栏时收进「更多」菜单，把宽度让给项目名（U-14）。
 */
export function projectFileHeaderActions({
  t,
  rootPath,
  isGlobal,
  canShowOfficeVersions,
  onOpenSearch,
  onOpenFolder,
  onOfficeVersions,
  onRefresh,
}: ProjectFileHeaderActionOptions): FileTreeColumnAction[] {
  const actions: FileTreeColumnAction[] = [
    {
      id: "search",
      icon: <SlotIcon slot={ICON_SLOT.FILES_SEARCH} size={ACTION_ICON_SIZE} />,
      label: t("fileSearch.open"),
      tooltip: `${t("fileSearch.open")} (${getModKeyLabel()}+F)`,
      onClick: onOpenSearch,
    },
  ];
  if (rootPath && !isGlobal) {
    actions.push({
      id: "open-folder",
      icon: <SlotIcon slot={ICON_SLOT.FILES_OPEN_FOLDER} size={ACTION_ICON_SIZE} />,
      label: t("files.panel.openFolder"),
      onClick: () => onOpenFolder(rootPath),
      collapsible: true,
    });
  }
  if (canShowOfficeVersions) {
    actions.push({
      id: "office-versions",
      icon: <SlotIcon slot={ICON_SLOT.FILES_VERSIONS} size={ACTION_ICON_SIZE} />,
      label: t("files.panel.officeVersions"),
      onClick: onOfficeVersions,
      collapsible: true,
    });
  }
  actions.push({
    id: "refresh",
    icon: <SlotIcon slot={ICON_SLOT.FILES_REFRESH} size={REFRESH_ICON_SIZE} />,
    label: t("files.panel.refresh"),
    disabled: !rootPath,
    onClick: onRefresh,
    collapsible: true,
  });
  return actions;
}
