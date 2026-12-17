/**
 * 主窗口里全局只挂一份、自己管开关的对话框：连接向导、新建文件、Office 未保存确认、
 * Office 保存冲突确认（必须在未保存确认之后：关闭时保存会叠在它上面）、
 * Office 通用选择框（Excel 保存冲突 / 外部改动、切回旧编辑器；放最后，叠在最上面）。
 * 都不收参数，谁要弹就调各自 store 的打开方法。从 `AppLayout.tsx` 拆出，那个文件不再往里加挂载点。
 */
import { ConnectWizardHost } from "../../features/connect-hub/wizard/ConnectWizardHost";
import { OfficeChoiceDialogHost } from "../../features/office-save/OfficeChoiceDialog";
import { OfficeSaveConflictDialogHost } from "../../features/office-save/OfficeSaveConflictDialogHost";
import { OfficeUnsavedDialogHost } from "../../features/office-save/OfficeUnsavedDialogHost";
import { NewFileDialog } from "../editor/NewFileDialog";

export function MainWindowDialogHosts() {
  return (
    <>
      <ConnectWizardHost />
      <NewFileDialog />
      <OfficeUnsavedDialogHost />
      <OfficeSaveConflictDialogHost />
      <OfficeChoiceDialogHost />
    </>
  );
}
