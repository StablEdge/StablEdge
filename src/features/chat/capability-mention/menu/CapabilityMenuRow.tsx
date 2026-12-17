/**
 * 「/」菜单里的可选行：条目（技能 / 插件 / MCP 服务 / CLI）、MCP 工具、「其余 N 个」。
 *
 * 行布局沿用 `SkillSuggestMenu`：「图标 → 名字 → 描述」一行，描述单行省略；行尾依次是
 * 提醒 / 版本标签、「N 个工具 ›」展开钮、图钉。不可用的行图标与名字半透明，行尾是原因 +
 * 「去处理 ›」（没有去处理的只写原因）。可用的插件行尾是接入方式标签（常驻 / 按需 / 工作区，
 * 稿第 1 节与 ⑥），工作区正在打开时换成「正在打开…」。行本身不是 <button>（里面还有按钮），键盘交互在输入框上。
 *
 * 行首图标与名字高亮见 `CapabilityMenuRowParts`，行尾见 `CapabilityMenuRowTail`。
 */
import type { MouseEvent } from "react";
import { ChevronDown, Wrench } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  SKILL_MENU_DESC_CLASS,
  SKILL_MENU_ICON_CLASS,
  SKILL_MENU_IDX_ATTR,
  SKILL_MENU_NAME_CLASS,
  SKILL_MENU_ROW_ACTIVE_CLASS,
  SKILL_MENU_ROW_CLASS,
  SKILL_MENU_ROW_HEIGHT_PX,
} from "../../../../components/Chat/SkillSuggestMenu";
import {
  CAP_MENU_MORE_ICON_CLASS,
  CAP_MENU_MORE_NAME_CLASS,
  CAP_MENU_NAME_MONO_CLASS,
  CAP_MENU_ROW_OFF_FADE_CLASS,
  CAP_MENU_SMALL_ICON_SIZE,
  CAP_MENU_TOOL_NAME_CLASS,
  CAP_MENU_TOOL_ROW_CLASS,
  CAP_MENU_TOOL_ROW_HEIGHT_PX,
} from "./capabilityMenuClasses";
import { isCapabilityMenuEntryUsable } from "./capabilityMenuRows";
import {
  HighlightedName,
  PluginRowIcon,
  ROW_ICON_SIZE,
  RowKindIcon,
} from "./CapabilityMenuRowParts";
import { OffTail, UsableTail, type CapabilityMenuRowProps } from "./CapabilityMenuRowTail";

export type { CapabilityMenuRowProps } from "./CapabilityMenuRowTail";

const MENU_I18N = "composer.capMenu.";

export function CapabilityMenuRow(props: CapabilityMenuRowProps) {
  const { t } = useTranslation("chat");
  const { row, idx, active, query, onHover, onPick } = props;
  const isTool = row.type === "tool";
  const rowProps = {
    role: "option",
    "aria-selected": active,
    [SKILL_MENU_IDX_ATTR]: idx,
    onMouseDown: (event: MouseEvent) => event.preventDefault(),
    onClick: () => onPick(row),
    onMouseEnter: () => onHover(idx),
    className: `${SKILL_MENU_ROW_CLASS} ${active ? SKILL_MENU_ROW_ACTIVE_CLASS : ""} ${isTool ? CAP_MENU_TOOL_ROW_CLASS : ""}`,
    style: { height: isTool ? CAP_MENU_TOOL_ROW_HEIGHT_PX : SKILL_MENU_ROW_HEIGHT_PX },
  };
  if (row.type === "more") {
    return (
      <div {...rowProps} data-row-type="more">
        <ChevronDown
          size={ROW_ICON_SIZE}
          className={`${SKILL_MENU_ICON_CLASS} ${CAP_MENU_MORE_ICON_CLASS}`}
        />
        <span className={CAP_MENU_MORE_NAME_CLASS}>
          {t(`${MENU_I18N}more`, { count: row.count })}
        </span>
        <span className={SKILL_MENU_DESC_CLASS}>
          {t(`${MENU_I18N}moreHint`, { kind: t(`${MENU_I18N}kind.${row.kind}`) })}
        </span>
      </div>
    );
  }
  const { entry } = row;
  const off = !isCapabilityMenuEntryUsable(entry);
  const fade = off ? CAP_MENU_ROW_OFF_FADE_CLASS : "";
  const mono = isTool || entry.kind === "cli";
  return (
    <div {...rowProps} data-row-type={row.type} data-off={off || undefined}>
      {isTool ? (
        <Wrench size={CAP_MENU_SMALL_ICON_SIZE} className={`${SKILL_MENU_ICON_CLASS} ${fade}`} />
      ) : entry.kind === "plugin" && entry.item ? (
        <PluginRowIcon pluginId={entry.item.ref.target} className={fade} />
      ) : (
        <RowKindIcon kind={entry.kind} className={fade} />
      )}
      <span
        className={`${isTool ? CAP_MENU_TOOL_NAME_CLASS : SKILL_MENU_NAME_CLASS} ${mono && !isTool ? CAP_MENU_NAME_MONO_CLASS : ""} ${fade}`}
      >
        <HighlightedName name={entry.name} query={query} />
      </span>
      <span className={SKILL_MENU_DESC_CLASS}>
        {entry.description || t("composer.noDescription")}
      </span>
      {off ? (
        <OffTail entry={entry} onFix={() => onPick(row)} />
      ) : (
        <UsableTail {...props} entry={entry} />
      )}
    </div>
  );
}
