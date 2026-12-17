/**
 * Canvas Excel 的两种「文件被别处改过」提问（0.4.5 Canvas 设默认，A 线），都用通用选择框 `askOfficeChoice`：
 * - 保存冲突（差距表第 5 项）：保存时宿主报 OFFICE_XLSX_BASE_CHANGED → 取消 / 载入新版本 / 仍然保存，
 *   选项值沿用旧编辑器 `guardOfficeOverwrite` 的 OFFICE_SAVE_CONFLICT_CHOICE。
 *   按路径保存手里没有旧底稿的整份文件，「仍然保存」是不核指纹再存一次：我的改动写进磁盘上的新版本，同一格以我的为准。
 * - 外部改动（第 4、33 项）：有未保存的改动时磁盘变了 → 载入新版 / 保留我的（默认）。
 *   LIVE 是开着时变的（保留就接着编辑，保存时再走上面那个）；AWAY 是切走期间变的（保留就把改动重放到新版本上）。
 */
import { tEditor } from "../../i18n/t";
import { OFFICE_CHOICE_TONE, askOfficeChoice } from "../office-save/officeChoice";
import {
  OFFICE_SAVE_CONFLICT_CHOICE,
  type OfficeSaveConflictChoice,
} from "../office-save/officeSaveConflict";

export const XLSX_EXTERNAL_CHANGE_CHOICE = {
  LOAD_NEW: "loadNew",
  KEEP_MINE: "keepMine",
} as const;

export type XlsxExternalChangeChoice =
  (typeof XLSX_EXTERNAL_CHANGE_CHOICE)[keyof typeof XLSX_EXTERNAL_CHANGE_CHOICE];

export const XLSX_EXTERNAL_CHANGE_KIND = {
  LIVE: "live",
  AWAY: "away",
} as const;

export type XlsxExternalChangeKind =
  (typeof XLSX_EXTERNAL_CHANGE_KIND)[keyof typeof XLSX_EXTERNAL_CHANGE_KIND];

const EXTERNAL_MESSAGE_KEY: Record<XlsxExternalChangeKind, string> = {
  [XLSX_EXTERNAL_CHANGE_KIND.LIVE]: "office.xlsxConflict.liveMessage",
  [XLSX_EXTERNAL_CHANGE_KIND.AWAY]: "office.xlsxConflict.awayMessage",
};

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function askXlsxSaveConflict(path: string): Promise<OfficeSaveConflictChoice> {
  return askOfficeChoice({
    title: tEditor("office.saveConflict.title"),
    message: tEditor("office.xlsxConflict.saveMessage", { name: fileName(path) }),
    options: [
      {
        id: OFFICE_SAVE_CONFLICT_CHOICE.CANCEL,
        label: tEditor("office.saveConflict.cancel"),
        tone: OFFICE_CHOICE_TONE.CANCEL,
      },
      {
        id: OFFICE_SAVE_CONFLICT_CHOICE.RELOAD,
        label: tEditor("office.xlsxConflict.reload"),
        tone: OFFICE_CHOICE_TONE.DANGER,
      },
      {
        id: OFFICE_SAVE_CONFLICT_CHOICE.OVERWRITE,
        label: tEditor("office.xlsxConflict.overwrite"),
        tone: OFFICE_CHOICE_TONE.DANGER,
      },
    ],
    cancelId: OFFICE_SAVE_CONFLICT_CHOICE.CANCEL,
  });
}

export function askXlsxExternalChange(
  path: string,
  kind: XlsxExternalChangeKind,
): Promise<XlsxExternalChangeChoice> {
  return askOfficeChoice({
    title: tEditor("office.saveConflict.title"),
    message: tEditor(EXTERNAL_MESSAGE_KEY[kind], { name: fileName(path) }),
    options: [
      {
        id: XLSX_EXTERNAL_CHANGE_CHOICE.KEEP_MINE,
        label: tEditor("office.xlsxConflict.keepMine"),
        tone: OFFICE_CHOICE_TONE.CANCEL,
      },
      {
        id: XLSX_EXTERNAL_CHANGE_CHOICE.LOAD_NEW,
        label: tEditor("office.xlsxConflict.loadNew"),
        tone: OFFICE_CHOICE_TONE.DANGER,
      },
    ],
    cancelId: XLSX_EXTERNAL_CHANGE_CHOICE.KEEP_MINE,
  });
}
