/**
 * 产物卡上直接摆出来的操作按钮，产物栏行卡和对话里的缩略图条小块共用这一份清单。
 *
 * 普通产物三个：打开文件、在文件夹中显示、另存为。插件包多一个「安装」，
 * 调研报告多一个「存入项目」；这两个是主按钮，排在最前面。
 */
import {
  Download,
  ExternalLink,
  FolderInput,
  FolderSearch,
  PackagePlus,
  type LucideIcon,
} from "../../shared/ui/icons";
import { isPluginPackage } from "./artifactRows";
import type { ArtifactCardLabels } from "./types";

export interface ArtifactQuickHandlers {
  open: () => void;
  reveal: () => void;
  saveAs: () => void;
  /** 只有插件包会用到；不传就不显示「安装」。 */
  install?: () => void;
  /** 只有调研报告会用到；不传就不显示「存入项目」。 */
  saveToProject?: () => void;
}

export interface ArtifactQuickAction {
  id: string;
  label: string;
  icon: LucideIcon;
  primary: boolean;
  run: () => void;
}

type QuickLabels = Pick<
  ArtifactCardLabels,
  "openFile" | "revealFolder" | "saveAs" | "install" | "saveToProject"
>;

export function artifactQuickActions(
  fileName: string,
  handlers: ArtifactQuickHandlers,
  labels: QuickLabels,
): ArtifactQuickAction[] {
  const actions: ArtifactQuickAction[] = [];
  if (handlers.install && isPluginPackage(fileName)) {
    actions.push({
      id: "install",
      label: labels.install,
      icon: PackagePlus,
      primary: true,
      run: handlers.install,
    });
  }
  if (handlers.saveToProject) {
    actions.push({
      id: "saveToProject",
      label: labels.saveToProject,
      icon: FolderInput,
      primary: true,
      run: handlers.saveToProject,
    });
  }
  // 「用系统应用打开」不能用文件夹形状的图标，否则会被当成「打开文件夹」。
  actions.push(
    { id: "open", label: labels.openFile, icon: ExternalLink, primary: false, run: handlers.open },
    {
      id: "reveal",
      label: labels.revealFolder,
      icon: FolderSearch,
      primary: false,
      run: handlers.reveal,
    },
    { id: "saveAs", label: labels.saveAs, icon: Download, primary: false, run: handlers.saveAs },
  );
  return actions;
}
