/**
 * 工具栏里的下拉框：字体、字号、数字格式（稿 1-2、1-4）。
 * 选区里不一致时留空；数字格式的「其他格式…」弹小浮层输入格式代码。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { XlsxStylePatch } from "../../../generated/commands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { EDIT_MENU_BOUNDARY_PADDING } from "../../../shared/ui/editMenu";
import { FIELD_COMPACT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import {
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  DropdownShell,
} from "../../../shared/ui/overlay";
import {
  localeNumFmt,
  numFmtCode,
  numFmtIdOf,
  XLSX_NUM_FMT_IDS,
  type XlsxNumFmtId,
  type XlsxToolbarStyle,
} from "./toolbarModel";
import { TOOLBAR_SELECT_CLASS } from "./toolbarStyles";

/** 常用字体（文件里用到的其他字体会临时加进列表）。 */
export const XLSX_FONT_NAMES = [
  "等线",
  "宋体",
  "微软雅黑",
  "黑体",
  "楷体",
  "仿宋",
  "Calibri",
  "Arial",
  "Times New Roman",
  "Cambria",
  "Consolas",
  "Segoe UI",
] as const;
export const XLSX_FONT_SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

const MIXED = "";
const CUSTOM = "__custom";

type ApplyStyle = (patch: XlsxStylePatch) => void;

export function XlsxFontControls({
  style,
  disabled,
  onStyle,
}: {
  style: XlsxToolbarStyle | null;
  disabled: boolean;
  onStyle: ApplyStyle;
}) {
  const { t } = useTranslation("editor");
  const name = style?.fontName ?? null;
  const size = style?.fontSize ?? null;
  const names: string[] =
    name && !XLSX_FONT_NAMES.includes(name as never)
      ? [name, ...XLSX_FONT_NAMES]
      : [...XLSX_FONT_NAMES];
  const sizes =
    size !== null && !XLSX_FONT_SIZES.includes(size)
      ? [...XLSX_FONT_SIZES, size].sort((a, b) => a - b)
      : XLSX_FONT_SIZES;
  return (
    <>
      <select
        aria-label={t("office.xlsxTools.toolbar.font")}
        title={t("office.xlsxTools.toolbar.font")}
        disabled={disabled}
        value={name ?? MIXED}
        onChange={(event) => onStyle({ font_name: event.currentTarget.value })}
        className={`${TOOLBAR_SELECT_CLASS} w-[108px]`}
      >
        {name === null ? <option value={MIXED} disabled /> : null}
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
      <select
        aria-label={t("office.xlsxTools.toolbar.fontSize")}
        title={t("office.xlsxTools.toolbar.fontSize")}
        disabled={disabled}
        value={size === null ? MIXED : String(size)}
        onChange={(event) => onStyle({ font_size_pt: Number(event.currentTarget.value) })}
        className={`${TOOLBAR_SELECT_CLASS} w-[56px]`}
      >
        {size === null ? <option value={MIXED} disabled /> : null}
        {sizes.map((s) => (
          <option key={s} value={String(s)}>
            {s}
          </option>
        ))}
      </select>
    </>
  );
}

function CustomFormatForm({
  initial,
  onClose,
  onSubmit,
}: {
  initial: string;
  onClose: () => void;
  onSubmit: (code: string) => void;
}) {
  const { t } = useTranslation("editor");
  const [code, setCode] = useState(initial);
  const valid = code.trim().length > 0;
  const submit = () => {
    if (!valid) return;
    onClose();
    onSubmit(code.trim());
  };
  return (
    <form
      className="flex w-[240px] flex-col gap-2 p-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="flex flex-col gap-1.5 text-caption text-fg-secondary">
        {t("office.xlsxTools.numFmt.customLabel")}
        <input
          autoFocus
          value={code}
          spellCheck={false}
          onChange={(event) => setCode(event.currentTarget.value)}
          className={`${FIELD_COMPACT_INPUT_CLASS} font-mono`}
        />
      </label>
      <div className="flex justify-end gap-1.5">
        <ActionButton onClick={onClose}>{t("office.xlsxTools.cancel")}</ActionButton>
        <ActionButton variant={ACTION_BUTTON_VARIANT.PRIMARY} disabled={!valid} onClick={submit}>
          {t("office.xlsxTools.ok")}
        </ActionButton>
      </div>
    </form>
  );
}

export function XlsxNumFmtControl({
  style,
  disabled,
  onStyle,
}: {
  style: XlsxToolbarStyle | null;
  disabled: boolean;
  onStyle: ApplyStyle;
}) {
  const { t, i18n } = useTranslation("editor");
  const [customOpen, setCustomOpen] = useState(false);
  const localized = localeNumFmt(i18n.language);
  const code = style?.numFmt ?? null;
  const id = code === null ? null : numFmtIdOf(code, localized);
  const value = code === null ? MIXED : (id ?? code);
  return (
    <DropdownShell
      open={customOpen}
      onOpenChange={setCustomOpen}
      offset={4}
      role="dialog"
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_OVERLAY_Z_CLASS}`}
      trigger={({ ref }) => (
        <select
          ref={ref}
          aria-label={t("office.xlsxTools.toolbar.numFmt")}
          title={t("office.xlsxTools.toolbar.numFmt")}
          disabled={disabled}
          value={value}
          onChange={(event) => {
            const next = event.currentTarget.value;
            if (next === CUSTOM) setCustomOpen(true);
            else onStyle({ num_fmt: numFmtCode(next as XlsxNumFmtId, localized) });
          }}
          className={`${TOOLBAR_SELECT_CLASS} w-[92px]`}
        >
          {code === null ? <option value={MIXED} disabled /> : null}
          {XLSX_NUM_FMT_IDS.map((fmt) => (
            <option key={fmt} value={fmt}>
              {t(`office.xlsxTools.numFmt.${fmt}`)}
            </option>
          ))}
          {code !== null && id === null ? <option value={code}>{code}</option> : null}
          <option value={CUSTOM}>{t("office.xlsxTools.numFmt.custom")}</option>
        </select>
      )}
    >
      {customOpen ? (
        <CustomFormatForm
          initial={code ?? ""}
          onClose={() => setCustomOpen(false)}
          onSubmit={(next) => onStyle({ num_fmt: next })}
        />
      ) : null}
    </DropdownShell>
  );
}
