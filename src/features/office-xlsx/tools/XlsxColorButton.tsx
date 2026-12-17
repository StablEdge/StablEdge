/**
 * 字体颜色 / 填充色按钮（稿 1-3）：左半边直接套用上次选的颜色，右边小箭头展开调色板。
 * 调色板：自动 / 无填充、10×6 主题色、标准色、最近使用（本机记 8 个）、其他颜色（系统取色）。
 */
import { ChevronDown, Pipette, type LucideIcon } from "../../../shared/ui/icons";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STORAGE_KEY } from "../../../platform/storage";
import { EDIT_MENU_BOUNDARY_PADDING } from "../../../shared/ui/editMenu";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  contextMenuItemClass,
  DropdownShell,
} from "../../../shared/ui/overlay";
import {
  normalizeHex,
  pushRecentColor,
  themeShades,
  XLSX_RECENT_COLORS_MAX,
  XLSX_STANDARD_COLORS,
  XLSX_THEME_COLORS,
} from "./toolbarModel";
import { TOOLBAR_BUTTON_CLASS } from "./toolbarStyles";

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY.SE_XLSX_RECENT_COLORS_V1);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list)
      ? list
          .map((c) => (typeof c === "string" ? normalizeHex(c) : null))
          .filter((c): c is string => c !== null)
          .slice(0, XLSX_RECENT_COLORS_MAX)
      : [];
  } catch {
    return [];
  }
}

function writeRecent(list: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY.SE_XLSX_RECENT_COLORS_V1, JSON.stringify(list));
  } catch {
    // 存不下就只在本次会话里记。
  }
}

function Swatch({ hex, onPick }: { hex: string; onPick: (hex: string) => void }) {
  return (
    <button
      type="button"
      title={`#${hex}`}
      aria-label={`#${hex}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onPick(hex)}
      className="h-4 w-4 rounded-[2px] border border-line hover:outline hover:outline-2 hover:outline-brand-500"
      style={{ background: `#${hex}` }}
    />
  );
}

function Palette({
  clearLabel,
  recent,
  onPick,
}: {
  clearLabel: string;
  recent: string[];
  /** "" = 自动色 / 无填充。 */
  onPick: (hex: string) => void;
}) {
  const { t } = useTranslation("editor");
  const pickerRef = useRef<HTMLInputElement>(null);
  const heading = "mt-2 mb-1 px-1 text-caption text-fg-subtle";
  return (
    <div className="w-[236px] p-1.5">
      <button type="button" className={contextMenuItemClass()} onClick={() => onPick("")}>
        <span className="relative inline-block h-4 w-4 overflow-hidden rounded-[2px] border border-line">
          <span className="absolute left-1/2 top-[-3px] h-[22px] w-px rotate-45 bg-danger" />
        </span>
        {clearLabel}
      </button>
      <div className={heading}>{t("office.xlsxTools.color.theme")}</div>
      <div className="grid grid-cols-10 gap-[3px] px-1">
        {XLSX_THEME_COLORS.map((hex) => (
          <div key={hex} className="flex flex-col gap-[2px]">
            <Swatch hex={hex} onPick={onPick} />
            {themeShades(hex).map((shade) => (
              <Swatch key={shade} hex={shade} onPick={onPick} />
            ))}
          </div>
        ))}
      </div>
      <div className={heading}>{t("office.xlsxTools.color.standard")}</div>
      <div className="grid grid-cols-10 gap-[3px] px-1">
        {XLSX_STANDARD_COLORS.map((hex) => (
          <Swatch key={hex} hex={hex} onPick={onPick} />
        ))}
      </div>
      {recent.length > 0 ? (
        <>
          <div className={heading}>{t("office.xlsxTools.color.recent")}</div>
          <div className="grid grid-cols-10 gap-[3px] px-1">
            {recent.map((hex) => (
              <Swatch key={hex} hex={hex} onPick={onPick} />
            ))}
          </div>
        </>
      ) : null}
      <div className={CONTEXT_MENU_DIVIDER_CLASS} />
      <button
        type="button"
        className={contextMenuItemClass()}
        onClick={() => pickerRef.current?.click()}
      >
        <Pipette size={14} />
        {t("office.xlsxTools.color.more")}
      </button>
      <input
        ref={pickerRef}
        type="color"
        tabIndex={-1}
        aria-hidden
        className="sr-only"
        onChange={(event) => {
          const hex = normalizeHex(event.currentTarget.value);
          if (hex) onPick(hex);
        }}
      />
    </div>
  );
}

export function XlsxColorButton({
  icon: Icon,
  label,
  clearLabel,
  initial,
  disabled,
  onApply,
}: {
  icon: LucideIcon;
  label: string;
  clearLabel: string;
  /** 第一次用时左半边套用的颜色。 */
  initial: string;
  disabled?: boolean;
  /** "RRGGBB"；"" = 自动色 / 无填充。 */
  onApply: (hex: string) => void;
}) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState(initial);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const pick = (hex: string) => {
    setOpen(false);
    setLast(hex);
    if (hex) {
      const next = pushRecentColor(recent, hex);
      setRecent(next);
      writeRecent(next);
    }
    onApply(hex);
  };
  return (
    <div className="inline-flex items-center">
      <button
        type="button"
        title={label}
        aria-label={label}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onApply(last)}
        className={`${TOOLBAR_BUTTON_CLASS} flex-col !gap-0 rounded-r-none`}
      >
        <Icon size={14} />
        <span
          className="h-[3px] w-4 rounded-[1px] border border-line"
          style={{ background: last ? `#${last}` : "transparent" }}
        />
      </button>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        offset={4}
        role="dialog"
        boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
        className={`${CONTEXT_MENU_PANEL_CLASS} ${CONTEXT_MENU_OVERLAY_Z_CLASS}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            ref={ref}
            type="button"
            disabled={disabled}
            aria-label={t("office.xlsxTools.color.open", { name: label })}
            aria-expanded={open}
            onMouseDown={(event) => event.preventDefault()}
            className={`${TOOLBAR_BUTTON_CLASS} !w-4 !px-0 rounded-l-none`}
            {...getReferenceProps()}
          >
            <ChevronDown size={11} />
          </button>
        )}
      >
        <Palette clearLabel={clearLabel} recent={recent} onPick={pick} />
      </DropdownShell>
    </div>
  );
}
