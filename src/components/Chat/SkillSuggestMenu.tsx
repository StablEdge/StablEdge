/**
 * 输入框里 `/` 唤出的技能菜单：与输入框等宽、贴在输入框上方。
 *
 * 顶部「技能 (N)」分组标题（N 为过滤后的条数）；每行「图标 → 技能名 → 描述」同一行，
 * 描述单行省略。选中行（键盘上下或鼠标悬停）用主色浅底高亮，并始终滚入列表可视区。
 * 行尾图钉切换置顶（悬停 / 选中时显示，已置顶常显）；排序在 `useChatAutocomplete` 里做，
 * `skills` 传进来就是置顶在前的顺序，键盘下标与它一致。
 * 键盘行为（上下 / 回车 / Tab / Esc）仍由 `useComposerHandlers` 处理，这里只负责渲染。
 */
import { useLayoutEffect, useRef, type MouseEvent, type Ref } from "react";
import { Pin, Puzzle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import { CascaderShell } from "../../shared/ui/overlay";
import type { SkillBrief } from "./chatHelpers";
import { useSkillPins } from "./skillPins";

/** 每行高度（px）。 */
export const SKILL_MENU_ROW_HEIGHT_PX = 40;
/** 列表区最多同时显示的行数，超出后在列表内部滚动。 */
export const SKILL_MENU_MAX_VISIBLE_ROWS = 8;
/** 弹层与输入框上沿的间距（px）。 */
const SKILL_MENU_OFFSET_PX = 8;
const SKILL_MENU_ICON_SIZE = 16;
const SKILL_MENU_PIN_ICON_SIZE = 14;
/** 行与行之间的垂直间距（px）。 */
export const SKILL_MENU_ROW_GAP_PX = 2;
/** 行 / 列表上的下标属性，键盘移动时按它找到选中行。 */
export const SKILL_MENU_IDX_ATTR = "data-menu-idx";

/**
 * 面板：`w-0` + 定位层写入的 `min-width = 锚点宽度` 正好等于输入框宽度（不随描述长短伸缩）。
 * 外层 flex 列：上方放不下时面板按可用高度收缩，列表区跟着收缩并内部滚动。
 * 行高与列表高度按像素算（SKILL_MENU_LIST_MAX_HEIGHT_PX），所以面板不跟主题密度缩放。
 */
export const SKILL_MENU_PANEL_CLASS = `${DENSITY_FIXED_CLASS} flex w-0 flex-col overflow-hidden rounded-chat-block border bg-surface-overlay p-2 shadow-chat-pop`;
export const SKILL_MENU_GROUP_TITLE_CLASS = "shrink-0 px-2.5 pb-1.5 pt-1 text-micro text-fg-subtle";
/**
 * 列表区：始终预留滚动条位置（行宽不随有无滚动条跳动），右侧再留内边距，
 * 让行高亮 / 省略号与滚动条之间有空隙；面板的 `p-2` 让滚动条不贴边框。
 */
export const SKILL_MENU_LIST_CLASS =
  "flex min-h-0 shrink flex-col overflow-y-auto overscroll-contain pr-1.5 [scrollbar-gutter:stable]";
export const SKILL_MENU_ROW_CLASS =
  "group flex w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-chat-block px-2.5 text-left transition-colors";
export const SKILL_MENU_ROW_ACTIVE_CLASS = "bg-chat-selected";
export const SKILL_MENU_ICON_CLASS = "shrink-0 text-fg-muted";
export const SKILL_MENU_NAME_CLASS = "shrink-0 max-w-[50%] truncate text-body text-fg";
export const SKILL_MENU_DESC_CLASS = "min-w-0 flex-1 truncate text-caption text-fg-subtle";
export const SKILL_MENU_PIN_CLASS =
  "flex shrink-0 items-center justify-center rounded-chat-control p-1 transition-colors hover:bg-chat-block";
/** 未置顶：只在悬停 / 选中行出现。 */
export const SKILL_MENU_PIN_IDLE_CLASS =
  "text-fg-subtle opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-fg";
export const SKILL_MENU_PIN_IDLE_ACTIVE_CLASS = "text-fg-subtle opacity-100 hover:text-fg";
/** 已置顶：常显、主色、实心。 */
export const SKILL_MENU_PIN_ON_CLASS = "text-chat-selected-fg opacity-100";
const SKILL_MENU_PIN_ON_ICON_CLASS = "fill-current";
/**
 * 锚点：必须作为输入框外框（`relative`）的直接子节点渲染，
 * 这样贴住外框上沿、宽度即外框宽度。
 */
const SKILL_MENU_ANCHOR_CLASS = "pointer-events-none absolute inset-x-0 top-0 h-0";

export const SKILL_MENU_LIST_MAX_HEIGHT_PX =
  SKILL_MENU_ROW_HEIGHT_PX * SKILL_MENU_MAX_VISIBLE_ROWS +
  SKILL_MENU_ROW_GAP_PX * (SKILL_MENU_MAX_VISIBLE_ROWS - 1);

function pinClass(isPinned: boolean, isActive: boolean): string {
  const state = isPinned
    ? SKILL_MENU_PIN_ON_CLASS
    : isActive
      ? SKILL_MENU_PIN_IDLE_ACTIVE_CLASS
      : SKILL_MENU_PIN_IDLE_CLASS;
  return `${SKILL_MENU_PIN_CLASS} ${state}`;
}

/** 图钉上的按下不能抢走输入框焦点，也不能冒到行上触发插入。 */
function swallow(e: MouseEvent) {
  e.preventDefault();
  e.stopPropagation();
}

export interface SkillSuggestMenuProps {
  open: boolean;
  skills: SkillBrief[];
  activeIdx: number;
  panelRef: Ref<HTMLDivElement>;
  onActiveIdxChange: (idx: number) => void;
  onPick: (name: string) => void;
  onClose: () => void;
}

export function SkillSuggestMenu({
  open,
  skills,
  activeIdx,
  panelRef,
  onActiveIdxChange,
  onPick,
  onClose,
}: SkillSuggestMenuProps) {
  const { t } = useTranslation("chat");
  const listRef = useRef<HTMLDivElement>(null);
  const { pinned, toggle } = useSkillPins();

  // 选中行始终可见：键盘移动、列表变短后下标被夹紧时，都只滚列表自身到最近边。
  useLayoutEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector(`[${SKILL_MENU_IDX_ATTR}="${activeIdx}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIdx, open, skills]);

  return (
    <CascaderShell
      within="panel"
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      placement="top-start"
      role="listbox"
      offset={SKILL_MENU_OFFSET_PX}
      matchTriggerWidth
      panelRef={panelRef}
      className={SKILL_MENU_PANEL_CLASS}
      trigger={({ ref }) => <span ref={ref} aria-hidden className={SKILL_MENU_ANCHOR_CLASS} />}
    >
      <div className={SKILL_MENU_GROUP_TITLE_CLASS}>
        {t("composer.skillMenu.group", { count: skills.length })}
      </div>
      <div
        ref={listRef}
        className={SKILL_MENU_LIST_CLASS}
        style={{ maxHeight: SKILL_MENU_LIST_MAX_HEIGHT_PX, rowGap: SKILL_MENU_ROW_GAP_PX }}
      >
        {skills.map((skill, idx) => {
          const isActive = idx === activeIdx;
          const isPinned = pinned.has(skill.name);
          const pinLabel = t(isPinned ? "composer.skillMenu.unpin" : "composer.skillMenu.pin");
          // 行里要放图钉按钮，行本身不能再是 <button>（按钮不可嵌套）；
          // 键盘交互本就在输入框上，行只需响应鼠标。
          return (
            <div
              key={skill.name}
              role="option"
              aria-selected={isActive}
              {...{ [SKILL_MENU_IDX_ATTR]: idx }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(skill.name)}
              onMouseEnter={() => onActiveIdxChange(idx)}
              className={`${SKILL_MENU_ROW_CLASS} ${isActive ? SKILL_MENU_ROW_ACTIVE_CLASS : ""}`}
              style={{ height: SKILL_MENU_ROW_HEIGHT_PX }}
            >
              <Puzzle size={SKILL_MENU_ICON_SIZE} className={SKILL_MENU_ICON_CLASS} />
              <span className={SKILL_MENU_NAME_CLASS}>{skill.name}</span>
              <span className={SKILL_MENU_DESC_CLASS}>
                {skill.description || t("composer.noDescription")}
              </span>
              <button
                type="button"
                aria-label={pinLabel}
                aria-pressed={isPinned}
                title={pinLabel}
                tabIndex={-1}
                onMouseDown={swallow}
                onClick={(e) => {
                  swallow(e);
                  toggle(skill.name);
                }}
                className={pinClass(isPinned, isActive)}
              >
                <Pin
                  size={SKILL_MENU_PIN_ICON_SIZE}
                  className={isPinned ? SKILL_MENU_PIN_ON_ICON_CLASS : undefined}
                />
              </button>
            </div>
          );
        })}
      </div>
    </CascaderShell>
  );
}
