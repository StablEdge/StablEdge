/**
 * 自定义排序（稿 9）：最多 3 个关键字，可勾「第一行是标题」（勾上时列名显示标题文字）。
 * 确定后发一条 xlsx_sort_range（稳定排序）；范围由调用方算好（只选一格时已扩到数据区）。
 */
import { Plus, X } from "../../../shared/ui/icons";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { XlsxRange } from "../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { ICON_BUTTON_CLASS } from "../../../shared/ui/fieldControlStyles";
import { rangeText } from "../data/editOps";
import { columnLabel } from "../model/xlsxModel";
import { TOOLBAR_SELECT_CLASS } from "./toolbarStyles";
import { XLSX_TOOLS_MAX_SORT_KEYS, type XlsxSortKeyChoice } from "./toolOps";

export const XLSX_SORT_DIALOG_TEST_ID = "xlsx-tools-sort-dialog";
/** 列很多时下拉只列前这么多列。 */
const MAX_COLUMN_OPTIONS = 500;

export type XlsxSortDialogState = {
  range: XlsxRange;
  hasHeader: boolean;
  /** 主要关键字默认用活动格所在列。 */
  initialCol: number;
};

const KEY_LABELS = ["primary", "secondary", "third"] as const;

function SortForm({
  state,
  headerText,
  onClose,
  onSubmit,
}: {
  state: XlsxSortDialogState;
  headerText: (col: number) => string;
  onClose: () => void;
  onSubmit: (keys: XlsxSortKeyChoice[], hasHeader: boolean) => void;
}) {
  const { t } = useTranslation("editor");
  const checkId = useId();
  const [hasHeader, setHasHeader] = useState(state.hasHeader);
  const [keys, setKeys] = useState<XlsxSortKeyChoice[]>([
    { col: state.initialCol, descending: false },
  ]);
  const { c0, c1 } = state.range;
  const columns = Array.from(
    { length: Math.min(c1 - c0 + 1, MAX_COLUMN_OPTIONS) },
    (_, i) => c0 + i,
  );
  const columnName = (col: number) => {
    const letter = columnLabel(col);
    const title = hasHeader ? headerText(col).trim() : "";
    return title
      ? t("office.xlsxTools.sort.columnWithTitle", { title, col: letter })
      : t("office.xlsxTools.sort.column", { col: letter });
  };
  const update = (index: number, patch: Partial<XlsxSortKeyChoice>) =>
    setKeys((list) => list.map((k, i) => (i === index ? { ...k, ...patch } : k)));
  const nextFreeCol = () => columns.find((c) => !keys.some((k) => k.col === c)) ?? c0;
  return (
    <>
      <AppModalHeader
        title={t("office.xlsxTools.sort.title")}
        closeLabel={t("office.xlsxTools.cancel")}
      />
      <AppModalBody>
        <div className="flex items-center gap-4 text-body text-fg-secondary">
          <span>
            {t("office.xlsxTools.sort.range")} <b className="text-fg">{rangeText(state.range)}</b>
          </span>
          <label htmlFor={checkId} className="inline-flex items-center gap-1.5">
            <input
              id={checkId}
              type="checkbox"
              checked={hasHeader}
              onChange={(event) => setHasHeader(event.currentTarget.checked)}
            />
            {t("office.xlsxTools.sort.hasHeader")}
          </label>
        </div>
        {keys.map((key, index) => (
          <div
            key={KEY_LABELS[index]}
            className="mt-2 grid grid-cols-[84px_1fr_130px_24px] items-center gap-2 text-body"
          >
            <span className="text-fg-secondary">
              {t(`office.xlsxTools.sort.key.${KEY_LABELS[index]}`)}
            </span>
            <select
              aria-label={t(`office.xlsxTools.sort.key.${KEY_LABELS[index]}`)}
              value={key.col}
              onChange={(event) => update(index, { col: Number(event.currentTarget.value) })}
              className={TOOLBAR_SELECT_CLASS}
            >
              {columns.map((col) => (
                <option key={col} value={col}>
                  {columnName(col)}
                </option>
              ))}
            </select>
            <select
              aria-label={t("office.xlsxTools.sort.order")}
              value={key.descending ? "desc" : "asc"}
              onChange={(event) =>
                update(index, { descending: event.currentTarget.value === "desc" })
              }
              className={TOOLBAR_SELECT_CLASS}
            >
              <option value="asc">{t("office.xlsxTools.sort.asc")}</option>
              <option value="desc">{t("office.xlsxTools.sort.desc")}</option>
            </select>
            {index > 0 ? (
              <button
                type="button"
                aria-label={t("office.xlsxTools.sort.removeKey")}
                onClick={() => setKeys((list) => list.filter((_, i) => i !== index))}
                className={ICON_BUTTON_CLASS}
              >
                <X size={14} />
              </button>
            ) : (
              <span />
            )}
          </div>
        ))}
        {keys.length < XLSX_TOOLS_MAX_SORT_KEYS ? (
          <button
            type="button"
            onClick={() => setKeys((list) => [...list, { col: nextFreeCol(), descending: false }])}
            className="mt-2.5 inline-flex items-center gap-1 text-body text-brand-500 hover:text-brand-600"
          >
            <Plus size={13} />
            {t("office.xlsxTools.sort.addKey")}
          </button>
        ) : null}
        <p className="mt-3 text-caption text-fg-muted">{t("office.xlsxTools.sort.note")}</p>
      </AppModalBody>
      <AppModalFooter>
        <ActionButton onClick={onClose}>{t("office.xlsxTools.cancel")}</ActionButton>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          onClick={() => {
            onClose();
            onSubmit(keys, hasHeader);
          }}
        >
          {t("office.xlsxTools.ok")}
        </ActionButton>
      </AppModalFooter>
    </>
  );
}

export function XlsxSortDialog({
  state,
  headerText,
  onClose,
  onSubmit,
}: {
  state: XlsxSortDialogState | null;
  /** 首行某列的显示值（勾了「第一行是标题」时当列名）。 */
  headerText: (col: number) => string;
  onClose: () => void;
  onSubmit: (state: XlsxSortDialogState, keys: XlsxSortKeyChoice[], hasHeader: boolean) => void;
}) {
  if (!state) return null;
  return (
    <AppModal variant="compact" onClose={onClose}>
      <div data-testid={XLSX_SORT_DIALOG_TEST_ID} className="contents">
        <SortForm
          state={state}
          headerText={headerText}
          onClose={onClose}
          onSubmit={(keys, hasHeader) => onSubmit(state, keys, hasHeader)}
        />
      </div>
    </AppModal>
  );
}
