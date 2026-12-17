/**
 * Canvas Excel 的编辑外壳（批 2）：包在 XlsxCanvasSheetView 的网格和底栏外面。
 * - 可编辑时：给网格里的 XlsxCellEditor 提供编辑 context，挂 Office 编辑器标记和编辑器内 Ctrl/Cmd+S，
 *   顶上放名称框 + 编辑栏 + 保存按钮（传了 onUseLegacy 还有「切回旧编辑器」：有未保存的修改先问要不要放弃，
 *   正在保存时不让切）；
 * - 只读（大表入口、开发开关关着）：只透传 children，不提供编辑 context，看不到任何编辑入口。
 */
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";

import { OfficeOpenExternalButton } from "../../../components/editor/office/OfficeOpenExternalButton";
import { OFFICE_EDITOR_ATTR, OFFICE_SAVE_SHORTCUT_KEY } from "../../office-save/constants";
import { OfficeSaveControls } from "../../office-save/OfficeSaveControls";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxEditController } from "../useXlsxEditController";
import type { XlsxGridApi } from "./gridTypes";
import { XlsxEditContext } from "./xlsxEditContext";
import { XlsxFormulaBar } from "./XlsxFormulaBar";
import { confirmDiscardForLegacy } from "../xlsxLegacyConfirm";
import { XlsxUseLegacyButton } from "./XlsxUseLegacyButton";

type XlsxCanvasEditFrameProps = {
  session: XlsxSessionHandle;
  sheetId: string;
  readOnly: boolean;
  controller: XlsxEditController;
  selection: XlsxSelection | null;
  gridApiRef: RefObject<XlsxGridApi | null>;
  onUseLegacy?: () => void;
  children: ReactNode;
};

const FRAME_CLASS = "flex min-h-0 flex-1 flex-col";

export function XlsxCanvasEditFrame(props: XlsxCanvasEditFrameProps) {
  const { session, sheetId, readOnly, controller, selection, gridApiRef, onUseLegacy, children } =
    props;
  const { t } = useTranslation("editor");
  if (readOnly) return <div className={FRAME_CLASS}>{children}</div>;

  const { editing } = controller;
  const toLegacy = onUseLegacy
    ? async () => {
        if (controller.dirty && !(await confirmDiscardForLegacy(session.path))) return;
        onUseLegacy();
      }
    : null;
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if (event.key.toLowerCase() !== OFFICE_SAVE_SHORTCUT_KEY) return;
    event.preventDefault();
    event.stopPropagation();
    void editing.save();
  };

  return (
    <XlsxEditContext.Provider value={editing}>
      <div
        {...{ [OFFICE_EDITOR_ATTR]: "" }}
        onKeyDownCapture={onKeyDownCapture}
        className={FRAME_CLASS}
      >
        <XlsxFormulaBar
          session={session}
          sheetId={sheetId}
          selection={selection}
          gridApiRef={gridApiRef}
          editing={editing}
          editError={controller.editError}
          trailing={
            <>
              <OfficeSaveControls
                path={session.path}
                dirty={controller.dirty}
                saving={controller.saving}
                saveError={controller.saveError}
                onSave={() => void editing.save()}
              />
              <OfficeOpenExternalButton path={session.path} label={t("office.xlsx.openSystem")} />
              {toLegacy ? (
                <XlsxUseLegacyButton
                  onClick={() => void toLegacy()}
                  blockedHint={
                    controller.saving ? t("office.xlsxCanvas.switchToLegacySaving") : null
                  }
                />
              ) : null}
            </>
          }
        />
        {children}
      </div>
    </XlsxEditContext.Provider>
  );
}
