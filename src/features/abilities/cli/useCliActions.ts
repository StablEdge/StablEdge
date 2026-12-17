import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CliToolEntry } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { cliApi, cliErrorText } from "./cliApi";
import { CLI_CARD_MENU, type CliCardMenuAction } from "./constants";

/** 弹窗目标：`null` 关闭，`"new"` 手动添加，否则编辑该条目。 */
export const CLI_DIALOG_NEW = "new";
export type CliDialogTarget = CliToolEntry | typeof CLI_DIALOG_NEW | null;

export interface CliActions {
  /** 正在执行写命令的条目名（扫描不占用，看 `scanning`）。 */
  busyName: string | null;
  scanning: boolean;
  actionError: string | null;
  scan: () => Promise<void>;
  toggle: (name: string, next: boolean) => Promise<void>;
  runMenu: (tool: CliToolEntry, action: CliCardMenuAction) => void;
  dialog: CliDialogTarget;
  openAdd: () => void;
  closeDialog: () => void;
  saved: (tools: CliToolEntry[]) => void;
  deleteTarget: CliToolEntry | null;
  deleting: boolean;
  cancelDelete: () => void;
  confirmDelete: () => Promise<void>;
}

/** CLI 页上的动作：扫描、开关、更多菜单（编辑 / 重新检测 / 删除，删除先确认）。 */
export function useCliActions(replace: (tools: CliToolEntry[]) => void): CliActions {
  const { t } = useTranslation("skills");
  const [busyName, setBusyName] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<CliDialogTarget>(null);
  const [deleteTarget, setDeleteTarget] = useState<CliToolEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  /** 跑一个写命令：成功后换上宿主返回的全量列表，失败按错误码写进 actionError。 */
  const run = async (label: string, action: () => Promise<CliToolEntry[]>) => {
    setActionError(null);
    try {
      replace(await action());
    } catch (e) {
      logger.error(`[cli] ${label} failed:`, e);
      setActionError(cliErrorText(e, t));
    }
  };

  const runBusy = async (name: string, label: string, action: () => Promise<CliToolEntry[]>) => {
    setBusyName(name);
    await run(label, action);
    setBusyName(null);
  };

  const scan = async () => {
    setScanning(true);
    await run("scan", () => cliApi.scan());
    setScanning(false);
  };

  const toggle = (name: string, next: boolean) =>
    runBusy(name, "toggle", () => cliApi.setEnabled(name, next));

  const runMenu = (tool: CliToolEntry, action: CliCardMenuAction) => {
    if (action === CLI_CARD_MENU.EDIT) setDialog(tool);
    else if (action === CLI_CARD_MENU.DELETE) setDeleteTarget(tool);
    else void runBusy(tool.name, "redetect", () => cliApi.redetect(tool.name));
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleting(true);
    await runBusy(target.name, "remove", () => cliApi.remove(target.name));
    setDeleting(false);
    setDeleteTarget(null);
  };

  return {
    busyName,
    scanning,
    actionError,
    scan,
    toggle,
    runMenu,
    dialog,
    openAdd: () => setDialog(CLI_DIALOG_NEW),
    closeDialog: () => setDialog(null),
    saved: (tools) => {
      replace(tools);
      setDialog(null);
    },
    deleteTarget,
    deleting,
    cancelDelete: () => setDeleteTarget(null),
    confirmDelete,
  };
}
