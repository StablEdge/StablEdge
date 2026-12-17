/**
 * 「/」菜单里不可选的行：分组标题、模式拦截提示（写出当前模式名，稿 4.5）、组内空提示、
 * 大空状态（单个分类为空 / 过滤无果 / 什么都没装），以及工作区打开失败的提示。文案照稿第 1 节。
 */
import { CircleAlert, LayoutGrid, Plus, Search } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import type { AbilityDomainTarget } from "../../chips/chatChipOpeners";
import { CAPABILITY_MENU_KIND_ICON } from "./capabilityMenuIcons";
import {
  CAP_MENU_EMPTY_CELL_CLASS,
  CAP_MENU_EMPTY_CELL_ICON_CLASS,
  CAP_MENU_EMPTY_CLASS,
  CAP_MENU_EMPTY_GRID_CLASS,
  CAP_MENU_EMPTY_ICON_CLASS,
  CAP_MENU_EMPTY_ICON_SIZE,
  CAP_MENU_EMPTY_TITLE_CLASS,
  CAP_MENU_GROUP_CLASS,
  CAP_MENU_NOTICE_CLASS,
  CAP_MENU_NOTICE_ICON_CLASS,
  CAP_MENU_NOTICE_LINK_CLASS,
  CAP_MENU_SMALL_ICON_SIZE,
} from "./capabilityMenuClasses";
import {
  CAPABILITY_MENU_KINDS,
  type CapabilityMenuRow,
  type CapabilityMenuSelectableRow,
  type CapabilityMenuTab,
} from "./capabilityMenuRows";

const MENU_I18N = "composer.capMenu.";
const LINK_ARROW = " ›";

export interface CapabilityMenuNoticeProps {
  row: Exclude<CapabilityMenuRow, CapabilityMenuSelectableRow>;
  query: string;
  tab: CapabilityMenuTab;
  onGo: (domain: AbilityDomainTarget) => void;
  onSwitchToAgent?: () => void;
  /** 当前模式的名字（「Chat」「Plan」…）；不是模式本身拦下的（如团队对话）不传。 */
  modeLabel?: string;
}

/** 工作区插件打开失败、没有插入（稿 ⑥）。 */
export function CapabilityMenuOpenFailed({ name }: { name: string }) {
  const { t } = useTranslation("chat");
  return (
    <div className={CAP_MENU_NOTICE_CLASS} role="alert" data-row-type="openFailed">
      <CircleAlert size={CAP_MENU_SMALL_ICON_SIZE} className={CAP_MENU_NOTICE_ICON_CLASS} />
      <span className="min-w-0">{t(`${MENU_I18N}openFailed`, { name })}</span>
    </div>
  );
}

export function CapabilityMenuNotice({
  row,
  query,
  tab,
  onGo,
  onSwitchToAgent,
  modeLabel,
}: CapabilityMenuNoticeProps) {
  const { t } = useTranslation("chat");
  const kindLabel = (kind: string) => t(`${MENU_I18N}kind.${kind}`);
  switch (row.type) {
    case "header":
      return (
        <div className={CAP_MENU_GROUP_CLASS}>
          {t(`${MENU_I18N}group`, { kind: kindLabel(row.kind), count: row.count })}
        </div>
      );
    case "mode":
      return (
        <div className={CAP_MENU_NOTICE_CLASS} data-row-type="mode">
          <CircleAlert size={CAP_MENU_SMALL_ICON_SIZE} className={CAP_MENU_NOTICE_ICON_CLASS} />
          <span className="min-w-0">
            {modeLabel
              ? t(`${MENU_I18N}modeNoticeNamed`, { mode: modeLabel })
              : t(`${MENU_I18N}modeNotice`, { kind: kindLabel(row.kind) })}
          </span>
          {onSwitchToAgent && (
            <button type="button" className={CAP_MENU_NOTICE_LINK_CLASS} onClick={onSwitchToAgent}>
              {t(`${MENU_I18N}fix.switchAgent`)}
              {LINK_ARROW}
            </button>
          )}
        </div>
      );
    case "emptyInline": {
      const Icon = CAPABILITY_MENU_KIND_ICON[row.kind];
      return (
        <div className={CAP_MENU_NOTICE_CLASS} data-row-type="emptyInline">
          <Icon size={CAP_MENU_SMALL_ICON_SIZE} className={CAP_MENU_NOTICE_ICON_CLASS} />
          <span className="min-w-0">{t(`${MENU_I18N}empty.${row.kind}.text`)}</span>
          <button
            type="button"
            className={CAP_MENU_NOTICE_LINK_CLASS}
            onClick={() => onGo(row.kind)}
          >
            {t(`${MENU_I18N}empty.${row.kind}.action`)}
            {LINK_ARROW}
          </button>
        </div>
      );
    }
    case "emptyBig": {
      const Icon = CAPABILITY_MENU_KIND_ICON[row.kind];
      return (
        <div className={CAP_MENU_EMPTY_CLASS} data-row-type="emptyBig">
          <span className={CAP_MENU_EMPTY_ICON_CLASS}>
            <Icon size={CAP_MENU_EMPTY_ICON_SIZE} />
          </span>
          <div>{t(`${MENU_I18N}empty.${row.kind}.text`)}</div>
          <ActionButton
            icon={<Plus size={CAP_MENU_SMALL_ICON_SIZE} />}
            onClick={() => onGo(row.kind)}
          >
            {t(`${MENU_I18N}empty.${row.kind}.action`)}
          </ActionButton>
        </div>
      );
    }
    case "nomatch":
      return (
        <div className={CAP_MENU_EMPTY_CLASS} data-row-type="nomatch">
          <span className={CAP_MENU_EMPTY_ICON_CLASS}>
            <Search size={CAP_MENU_EMPTY_ICON_SIZE} />
          </span>
          <div>
            {t(`${MENU_I18N}nomatch`, {
              query,
              kind: tab === "all" ? t(`${MENU_I18N}kind.any`) : kindLabel(tab),
            })}
          </div>
          <ActionButton
            icon={<LayoutGrid size={CAP_MENU_SMALL_ICON_SIZE} />}
            onClick={() => onGo("all")}
          >
            {t(`${MENU_I18N}nomatchAction`)}
          </ActionButton>
        </div>
      );
    case "allEmpty":
      return (
        <div className={CAP_MENU_EMPTY_CLASS} data-row-type="allEmpty">
          <div className={CAP_MENU_EMPTY_TITLE_CLASS}>{t(`${MENU_I18N}allEmpty.title`)}</div>
          <div>{t(`${MENU_I18N}allEmpty.desc`)}</div>
          <div className={CAP_MENU_EMPTY_GRID_CLASS}>
            {CAPABILITY_MENU_KINDS.map((kind) => {
              const Icon = CAPABILITY_MENU_KIND_ICON[kind];
              return (
                <div key={kind} className={CAP_MENU_EMPTY_CELL_CLASS}>
                  <span className={CAP_MENU_EMPTY_CELL_ICON_CLASS}>
                    <Icon size={CAP_MENU_SMALL_ICON_SIZE} />
                  </span>
                  <div>{kindLabel(kind)}</div>
                  <ActionButton onClick={() => onGo(kind)}>
                    {t(`${MENU_I18N}empty.${kind}.action`)}
                  </ActionButton>
                </div>
              );
            })}
          </div>
        </div>
      );
  }
}
