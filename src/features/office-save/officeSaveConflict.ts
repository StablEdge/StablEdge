/**
 * 保存前检查「文件已在别处被修改」（0.4.5 止血，用户 11-18 定）。
 *
 * 编辑器有未保存修改时，自动重载会跳过这个标签（见 `editorFileReload.syncFromDisk`），
 * 所以标签上的 byteSize / modifiedMs 一直停在生成底稿那一刻的磁盘状态。保存会用这份旧底稿
 * 加本地改动整份写回；如果 Agent 或其它程序在这期间改过文件，对方的改动会被悄悄覆盖。
 *
 * 保存前再 stat 一次，比较口径和自动重载相同（大小 + 修改时间）；stat 变了再读盘，和标签记下的字节
 * 比一次——只改了修改时间、内容没变（被 touch、或原样写回）不算冲突。内容确实变了才问用户：
 * 仍然保存 / 载入新版本（丢掉自己的修改）/ 取消。Word、PPT、Excel 都经 `saveOfficeDocument`
 * 写盘，在那里统一拦截。
 *
 * Word 修订 / 批注的立即写入和撤销重做写回，写之前自己已经拿磁盘字节和底稿比过；标签字节
 * 在每次写完后都会更新，所以这里对它们不会弹窗（除非两次比较之间又被别处改了）。
 *
 * 标签没有记下修改时间（平台不提供，或标签还没读过盘）时无从比较，按原逻辑放行。
 */
import { create } from "zustand";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import { clearOfficeDraft } from "./officeDraftStore";

export const OFFICE_SAVE_CONFLICT_CHOICE = {
  OVERWRITE: "overwrite",
  RELOAD: "reload",
  CANCEL: "cancel",
} as const;

export type OfficeSaveConflictChoice =
  (typeof OFFICE_SAVE_CONFLICT_CHOICE)[keyof typeof OFFICE_SAVE_CONFLICT_CHOICE];

export const OFFICE_SAVE_CONFLICT_REASON = {
  /** 用户选了取消：磁盘和编辑器都没动，修改仍是未保存。 */
  CANCELLED: "cancelled",
  /** 用户选了载入新版本：草稿已丢弃，标签已按磁盘重读。 */
  RELOADED: "reloaded",
} as const;

export type OfficeSaveConflictReason =
  (typeof OFFICE_SAVE_CONFLICT_REASON)[keyof typeof OFFICE_SAVE_CONFLICT_REASON];

/** 保存因磁盘冲突而没有写盘。调用方按 `reason` 区分要不要提示。 */
export class OfficeSaveConflictError extends Error {
  readonly reason: OfficeSaveConflictReason;
  readonly path: string;

  constructor(reason: OfficeSaveConflictReason, path: string) {
    super(`office save conflict (${reason}): ${path}`);
    this.name = "OfficeSaveConflictError";
    this.reason = reason;
    this.path = path;
  }
}

export function isOfficeSaveConflict(
  err: unknown,
  reason?: OfficeSaveConflictReason,
): err is OfficeSaveConflictError {
  return err instanceof OfficeSaveConflictError && (reason === undefined || err.reason === reason);
}

interface PendingConflict {
  path: string;
  resolve: (choice: OfficeSaveConflictChoice) => void;
}

interface OfficeSaveConflictState {
  pending: PendingConflict | null;
  choose: (choice: OfficeSaveConflictChoice) => void;
}

export const useOfficeSaveConflictStore = create<OfficeSaveConflictState>()((set, get) => ({
  pending: null,
  choose: (choice) => {
    const pending = get().pending;
    set({ pending: null });
    pending?.resolve(choice);
  },
}));

/** 已有一个冲突在问时，后来的请求按取消处理，避免两个保存流程互相覆盖。 */
function requestChoice(path: string): Promise<OfficeSaveConflictChoice> {
  if (useOfficeSaveConflictStore.getState().pending) {
    return Promise.resolve(OFFICE_SAVE_CONFLICT_CHOICE.CANCEL);
  }
  return new Promise((resolve) => {
    useOfficeSaveConflictStore.setState({ pending: { path, resolve } });
  });
}

/** data URL 的 base64 正文（前缀里 MIME 写法不同不算不同）。 */
function payloadOf(dataUrl: string): string {
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

/**
 * 磁盘内容是否在标签记下的状态之后被改过。没有基线、或核对失败时返回 false：
 * 让保存照旧进行，由保存命令自己报错（例如文件已被删除）。
 */
export async function diskChangedSinceBase(path: string): Promise<boolean> {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === path);
  if (!tab || !isFileTab(tab) || tab.modifiedMs === null) return false;
  try {
    const meta = await invokeCmd(CMD.FS_STAT, { path });
    const modifiedMs = meta.modified_ms ?? null;
    const statSame =
      meta.size === tab.byteSize && (modifiedMs === null || modifiedMs === tab.modifiedMs);
    if (statSame) return false;
    if (!tab.dataUrl) return true;
    const disk = await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path });
    return payloadOf(disk) !== payloadOf(tab.dataUrl);
  } catch (err) {
    logger.warn(`保存前核对磁盘失败 (${path}): ${String(err)}`);
    return false;
  }
}

/**
 * 写盘前调用。磁盘没变直接返回；变了就弹窗：
 * - 仍然保存：返回，照常写盘；
 * - 取消：抛 `cancelled`；
 * - 载入新版本：丢草稿、清未保存标记、按磁盘强制重读，再抛 `reloaded`。
 */
export async function guardOfficeOverwrite(path: string): Promise<void> {
  if (!(await diskChangedSinceBase(path))) return;
  const choice = await requestChoice(path);
  if (choice === OFFICE_SAVE_CONFLICT_CHOICE.OVERWRITE) return;
  if (choice === OFFICE_SAVE_CONFLICT_CHOICE.RELOAD) {
    clearOfficeDraft(path);
    markFileTabDirty(path, false);
    await useEditorStore.getState().reloadFromDisk(path);
    throw new OfficeSaveConflictError(OFFICE_SAVE_CONFLICT_REASON.RELOADED, path);
  }
  throw new OfficeSaveConflictError(OFFICE_SAVE_CONFLICT_REASON.CANCELLED, path);
}
