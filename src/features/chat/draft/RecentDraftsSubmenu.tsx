/**
 * 输入框右键菜单里的「恢复最近草稿 ›」（Q-286-11）：二级列出这个对话最近几版被替换掉的原文，
 * 点一版即放回（与「已替换 N 字 · 恢复」同一个动作）。二级菜单的开合照表格右键菜单的做法：
 * 悬停 / 点击 / → 打开，不用 getReferenceProps 的点击切换。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { hydrateEditable } from "../../../components/Chat/chatInput";
import { ChevronRight, History } from "../../../shared/ui/icons";
import { EDIT_MENU_BOUNDARY_PADDING, EDIT_MENU_ICON_SIZE } from "../../../shared/ui/editMenu";
import {
  CONTEXT_MENU_PANEL_CLASS,
  DropdownShell,
  contextMenuItemClass,
} from "../../../shared/ui/overlay";
import { CHIP_SELECTOR } from "../composer/dropCaret";
import { DRAFT_HISTORY_PREVIEW_CHARS } from "./constants";
import type { DraftVersion } from "./draftHistoryStorage";
import type { RecentDrafts } from "./draftLoss";

export const RECENT_DRAFTS_MENU_TEST_ID = "composer-recent-drafts-menu";
export const RECENT_DRAFTS_ITEM_TEST_ID = "composer-recent-draft-item";

/** 二级菜单要盖过输入框右键菜单（`z-[10002]`）。 */
const SUBMENU_Z_CLASS = "z-[10003]";
const SUBMENU_OFFSET = 4;
/** chip 角上的 ×（删除按钮）不进预览。 */
const CHIP_CLOSE_GLYPH = /\u00d7/g;
const WHITESPACE_RUN = /\s+/g;
const ELLIPSIS = "…";
const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};
const DAY_FORMAT: Intl.DateTimeFormatOptions = { month: "2-digit", day: "2-digit" };

/** 一版的前几个字：chip 显示成 `[名称]`，空白折成一个空格。 */
export function draftPreview(version: DraftVersion): string {
  const holder = document.createElement("div");
  hydrateEditable(holder, version.text, version.hints);
  for (const chip of Array.from(holder.querySelectorAll(CHIP_SELECTOR))) {
    const label = (chip.textContent ?? "").replace(CHIP_CLOSE_GLYPH, "").trim();
    chip.replaceWith(label ? `[${label}]` : "");
  }
  const flat = (holder.textContent ?? "").replace(WHITESPACE_RUN, " ").trim();
  const chars = Array.from(flat);
  return chars.length > DRAFT_HISTORY_PREVIEW_CHARS
    ? `${chars.slice(0, DRAFT_HISTORY_PREVIEW_CHARS).join("")}${ELLIPSIS}`
    : flat;
}

/** 今天的只显示时分，更早的带上月日。 */
export function draftTimeLabel(savedAt: number, now = Date.now()): string {
  const at = new Date(savedAt);
  const time = at.toLocaleTimeString(undefined, TIME_FORMAT);
  if (at.toDateString() === new Date(now).toDateString()) return time;
  return `${at.toLocaleDateString(undefined, DAY_FORMAT)} ${time}`;
}

export function RecentDraftsSubmenu({
  drafts,
  onPick,
}: {
  drafts: RecentDrafts;
  onPick: (version: DraftVersion) => void;
}) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const disabled = drafts.versions.length === 0;
  return (
    <DropdownShell
      open={open && !disabled}
      onOpenChange={setOpen}
      placement="right-start"
      offset={SUBMENU_OFFSET}
      within="panel"
      role="menu"
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_PANEL_CLASS} ${SUBMENU_Z_CLASS}`}
      trigger={({ ref }) => (
        <button
          ref={ref}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          data-testid={RECENT_DRAFTS_MENU_TEST_ID}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") setOpen(true);
          }}
          className={`${contextMenuItemClass()} justify-between`}
        >
          <span className="flex items-center gap-2">
            <History size={EDIT_MENU_ICON_SIZE} />
            {t("draftHistory.menu")}
          </span>
          <ChevronRight size={EDIT_MENU_ICON_SIZE} className="ml-6 text-fg-subtle" />
        </button>
      )}
    >
      {drafts.versions.map((version, index) => (
        <button
          key={`${version.savedAt}-${index}`}
          type="button"
          role="menuitem"
          data-testid={RECENT_DRAFTS_ITEM_TEST_ID}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(version)}
          className={`${contextMenuItemClass()} gap-3`}
        >
          <span className="shrink-0 text-caption text-fg-subtle tabular-nums">
            {draftTimeLabel(version.savedAt)}
          </span>
          <span className="truncate">{draftPreview(version)}</span>
        </button>
      ))}
    </DropdownShell>
  );
}
