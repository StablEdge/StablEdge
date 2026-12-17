/**
 * 可编辑 Canvas 有未保存的修改时，「切回旧编辑器」先问一句（差距表第 6 项）。框用 A 线的通用选择框
 * askOfficeChoice（关窗、Esc、已有别的框在问时都按「保留修改」）。用户选放弃：清掉 Canvas 草稿和
 * 标签的未保存标记，免得之后关标签再被问、或再开 Canvas 时恢复出已放弃的修改。
 */
import { tEditor } from "../../i18n/t";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { baseName } from "../../stores/editorTabs";
import { askOfficeChoice, OFFICE_CHOICE_TONE } from "../office-save/officeChoice";
import { clearOfficeDraft } from "../office-save/officeDraftStore";

export const XLSX_LEGACY_CHOICE = {
  KEEP: "keep",
  DISCARD: "discard",
} as const;

/** 返回 true = 用户同意放弃修改并切回（草稿已清）；false = 保留修改，留在 Canvas。 */
export async function confirmDiscardForLegacy(path: string): Promise<boolean> {
  const choice = await askOfficeChoice({
    title: tEditor("office.xlsxCanvas.switchToLegacyConfirmTitle"),
    message: tEditor("office.xlsxCanvas.switchToLegacyConfirmMessage", { name: baseName(path) }),
    options: [
      {
        id: XLSX_LEGACY_CHOICE.KEEP,
        label: tEditor("office.xlsxCanvas.switchToLegacyKeep"),
        tone: OFFICE_CHOICE_TONE.CANCEL,
      },
      {
        id: XLSX_LEGACY_CHOICE.DISCARD,
        label: tEditor("office.xlsxCanvas.switchToLegacyDiscard"),
        tone: OFFICE_CHOICE_TONE.DANGER,
      },
    ],
    cancelId: XLSX_LEGACY_CHOICE.KEEP,
  });
  if (choice !== XLSX_LEGACY_CHOICE.DISCARD) return false;
  clearOfficeDraft(path);
  markFileTabDirty(path, false);
  return true;
}
