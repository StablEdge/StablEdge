/**
 * 网格上方批 3 的整块：样式工具栏（只读不显示）+ 查找条（只读也能查，浮在网格右上角）。
 * XlsxEditorBody 只挂这一行；宿主能切表时传 sheets / onSelectSheet，查找才有「整个工作簿」。
 */
import { Layers } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { XlsxSheetMeta } from "../../../generated/commands";
import { OFFICE_FIND_TOGGLE_ICON_SIZE } from "../../office-find/constants";
import { OfficeFindBar } from "../../office-find/OfficeFindBar";
import { OfficeFindToggle } from "../../office-find/OfficeFindBarParts";
import { useXlsxFind } from "./useXlsxFind";
import type { XlsxTools } from "./useXlsxTools";
import { XlsxToolbar, type XlsxInsertExtras } from "./XlsxToolbar";

export const XLSX_FIND_ANCHOR_TEST_ID = "xlsx-tools-find-anchor";

export function XlsxSheetTools({
  tools,
  sheets,
  onSelectSheet,
  renderInsertExtras,
}: {
  tools: XlsxTools;
  /** 不传用打开时的表清单。 */
  sheets?: readonly XlsxSheetMeta[];
  onSelectSheet?: (sheetId: string) => void;
  renderInsertExtras?: XlsxInsertExtras;
}) {
  const { t } = useTranslation("editor");
  const { toolbar } = tools;
  const { session, sheetId } = toolbar.ctx;
  const find = useXlsxFind({
    session,
    sheetId,
    sheets: sheets ?? session.open.sheets,
    api: toolbar.api,
    editable: toolbar.editable,
    sendOps: toolbar.sendOps,
    onSelectSheet,
  });
  const workbookLabel = t("office.xlsxTools.find.workbook");
  return (
    <>
      <XlsxToolbar
        tools={tools}
        renderInsertExtras={renderInsertExtras}
        onFind={() => find.openFind(null)}
      />
      {/* 零高度的定位层：查找条浮在网格右上角，不占布局。 */}
      <div data-testid={XLSX_FIND_ANCHOR_TEST_ID} className="relative z-30 h-0">
        <OfficeFindBar
          {...find.bar}
          extraToggles={
            find.workbook ? (
              <OfficeFindToggle
                active={find.workbook.on}
                label={workbookLabel}
                onClick={find.workbook.toggle}
              >
                <Layers size={OFFICE_FIND_TOGGLE_ICON_SIZE} />
              </OfficeFindToggle>
            ) : null
          }
        />
      </div>
    </>
  );
}
