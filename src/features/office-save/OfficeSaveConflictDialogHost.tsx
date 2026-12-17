import { useTranslation } from "react-i18next";
import { OfficeChoiceDialog } from "./OfficeChoiceDialog";
import { OFFICE_CHOICE_TONE } from "./officeChoice";
import { OFFICE_SAVE_CONFLICT_CHOICE, useOfficeSaveConflictStore } from "./officeSaveConflict";

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * 「文件已被改动」确认框：取消 / 放弃我的修改（载入对方的版本）/ 仍然保存（覆盖）。
 *
 * 后两个都会丢东西（一个丢自己的、一个丢对方的），都用危险色、不做主按钮；焦点默认在
 * 「取消」上，Enter 和 Esc 都是取消。界面用通用选择框 `OfficeChoiceDialog`（和 Excel Canvas 的冲突框同一个）。
 *
 * 挂在 `MainWindowDialogHosts`，放在未保存确认框之后：关闭标签时选「保存」也可能触发它，
 * 这时叠在未保存确认框上面，Esc 只关最上层，关掉后回到未保存确认框。
 */
export function OfficeSaveConflictDialogHost() {
  const { t } = useTranslation("editor");
  const pending = useOfficeSaveConflictStore((s) => s.pending);
  const choose = useOfficeSaveConflictStore((s) => s.choose);
  if (!pending) return null;

  return (
    <OfficeChoiceDialog
      request={{
        title: t("office.saveConflict.title"),
        message: t("office.saveConflict.message", { name: fileName(pending.path) }),
        options: [
          {
            id: OFFICE_SAVE_CONFLICT_CHOICE.CANCEL,
            label: t("office.saveConflict.cancel"),
            tone: OFFICE_CHOICE_TONE.CANCEL,
          },
          {
            id: OFFICE_SAVE_CONFLICT_CHOICE.RELOAD,
            label: t("office.saveConflict.reload"),
            tone: OFFICE_CHOICE_TONE.DANGER,
          },
          {
            id: OFFICE_SAVE_CONFLICT_CHOICE.OVERWRITE,
            label: t("office.saveConflict.overwrite"),
            tone: OFFICE_CHOICE_TONE.DANGER,
          },
        ],
        cancelId: OFFICE_SAVE_CONFLICT_CHOICE.CANCEL,
      }}
      onChoose={choose}
    />
  );
}
