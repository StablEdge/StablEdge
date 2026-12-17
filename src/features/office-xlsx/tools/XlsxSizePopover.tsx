/**
 * 「列宽…」「行高…」的小浮层（稿 4）：列宽按字符数、行高按磅，旁边换算成像素；填 0 等于隐藏（同 Excel）。
 * 不弹对话框；Enter 确定、Esc 取消。
 */
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { EDIT_MENU_BOUNDARY_PADDING } from "../../../shared/ui/editMenu";
import { FIELD_COMPACT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import {
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  DropdownShell,
} from "../../../shared/ui/overlay";
import type { XlsxToolAxis } from "./contextMenuModel";
import {
  colCharsToPx,
  colPxToChars,
  parseSizeInput,
  rowPtToPx,
  rowPxToPt,
  XLSX_COL_WIDTH_MAX_CHARS,
  XLSX_ROW_HEIGHT_MAX_PT,
} from "./sizeUnits";
import type { XlsxIndexSpan } from "./toolOps";

export const XLSX_SIZE_POPOVER_TEST_ID = "xlsx-tools-size-popover";

export type XlsxSizeEditorState = {
  x: number;
  y: number;
  axis: XlsxToolAxis;
  span: XlsxIndexSpan;
  /** 范围里第一行 / 列现在的像素尺寸（100% 缩放）。 */
  currentPx: number;
};

/** 显示用：最多两位小数，去掉多余的 0。 */
function formatSize(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function SizeForm({
  state,
  onClose,
  onSubmit,
}: {
  state: XlsxSizeEditorState;
  onClose: () => void;
  onSubmit: (value: number) => void;
}) {
  const { t } = useTranslation("editor");
  const inputId = useId();
  const isCol = state.axis === "col";
  const max = isCol ? XLSX_COL_WIDTH_MAX_CHARS : XLSX_ROW_HEIGHT_MAX_PT;
  const [text, setText] = useState(() =>
    formatSize(isCol ? colPxToChars(state.currentPx) : rowPxToPt(state.currentPx)),
  );
  const value = parseSizeInput(text, max);
  const px = value === null ? null : isCol ? colCharsToPx(value) : rowPtToPx(value);
  const submit = () => {
    if (value === null) return;
    onClose();
    onSubmit(value);
  };
  return (
    <form
      className="flex w-[232px] flex-col gap-2 p-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor={inputId} className="text-caption text-fg-secondary">
        {t(isCol ? "office.xlsxTools.size.colLabel" : "office.xlsxTools.size.rowLabel", { max })}
      </label>
      <div className="flex items-center gap-2">
        <div className="w-24 shrink-0">
          <input
            id={inputId}
            autoFocus
            inputMode="decimal"
            value={text}
            aria-invalid={value === null}
            onChange={(event) => setText(event.currentTarget.value)}
            onFocus={(event) => event.currentTarget.select()}
            className={`${FIELD_COMPACT_INPUT_CLASS} aria-[invalid=true]:border-danger`}
          />
        </div>
        <span className="text-caption text-fg-subtle" aria-live="polite">
          {px === null
            ? t("office.xlsxTools.size.invalid", { max })
            : t("office.xlsxTools.size.pixels", { px })}
        </span>
      </div>
      <div className="mt-1 flex justify-end gap-1.5">
        <ActionButton onClick={onClose}>{t("office.xlsxTools.cancel")}</ActionButton>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          disabled={value === null}
          onClick={submit}
        >
          {t("office.xlsxTools.ok")}
        </ActionButton>
      </div>
    </form>
  );
}

export function XlsxSizePopover({
  state,
  onClose,
  onSubmit,
}: {
  state: XlsxSizeEditorState | null;
  onClose: () => void;
  /** 列宽是字符数、行高是磅；0 = 隐藏。 */
  onSubmit: (state: XlsxSizeEditorState, value: number) => void;
}) {
  if (!state) return null;
  return (
    <DropdownShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      role="dialog"
      pointerAnchor={{ x: state.x, y: state.y }}
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_OVERLAY_Z_CLASS}`}
      floatingProps={{ "data-testid": XLSX_SIZE_POPOVER_TEST_ID }}
    >
      <SizeForm state={state} onClose={onClose} onSubmit={(value) => onSubmit(state, value)} />
    </DropdownShell>
  );
}
