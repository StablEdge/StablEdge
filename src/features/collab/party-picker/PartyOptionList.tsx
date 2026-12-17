/**
 * PartyPicker 的候选列表（纯展示）：状态提示 → 候选行（头像 + 显示名 + org_hint 副标题 + 勾）→
 * 截断提示。PartyPicker 与输入框 @ 菜单共用这一份行渲染，显示规则只在 partyModel 里定。
 *
 * 键盘高亮由外层管：PartyPicker 在搜索框上处理方向键，@ 菜单由输入框的按键处理器驱动。
 */
import type { ReactNode } from "react";
import { Check, User } from "../../../shared/ui/icons";
import {
  PARTY_AVATAR_ICON_SIZE,
  PARTY_CHECK_ICON_SIZE,
  PARTY_OPTION_IDX_ATTR,
  PARTY_SELECTION_MARK,
  PARTY_STYLE,
  PARTY_TEST_ID,
  type PartySelectionMark,
} from "./constants";
import { partyOptionDomId, type Party } from "./partyModel";

export interface PartyRowClasses {
  option: string;
  active: string;
  idle: string;
}

const DEFAULT_ROW_CLASSES: PartyRowClasses = {
  option: PARTY_STYLE.option,
  active: PARTY_STYLE.optionActive,
  idle: PARTY_STYLE.optionIdle,
};

export interface PartyOptionListProps {
  parties: readonly Party[];
  /** 已选中的 id（多选打勾、单选标当前值）。 */
  selectedIds?: ReadonlySet<string>;
  /** 键盘高亮的序号；-1 表示没有。 */
  activeIndex: number;
  /** 候选行 DOM id 前缀（配合搜索框的 aria-activedescendant）。 */
  idPrefix?: string;
  notice?: ReactNode;
  truncatedText?: string | null;
  /** 不可再选的行（多选已满时未选中的行）。 */
  isDisabled?: (party: Party) => boolean;
  onActiveIndexChange?: (index: number) => void;
  onPick: (party: Party, index: number) => void;
  /** 输入框 @ 菜单：按下时不抢焦点，避免编辑区失去光标。 */
  keepFocus?: boolean;
  rowClasses?: PartyRowClasses;
  noticeTestId?: string;
  truncatedTestId?: string;
  noticeClassName?: string;
  /** 分组渲染时本段第一行的全局序号，保证 DOM id 与键盘高亮跨组连续；默认 0。 */
  indexOffset?: number;
  /** 选中行的标法；默认打勾。 */
  selectionMark?: PartySelectionMark;
}

function PartyAvatar({ party }: { party: Party }) {
  if (party.avatar_url) {
    return <img src={party.avatar_url} alt="" className={PARTY_STYLE.avatar} />;
  }
  return (
    <span className={PARTY_STYLE.avatarFallback}>
      <User size={PARTY_AVATAR_ICON_SIZE} aria-hidden />
    </span>
  );
}

export function PartyOptionList({
  parties,
  selectedIds,
  activeIndex,
  idPrefix = "party",
  notice,
  truncatedText,
  isDisabled,
  onActiveIndexChange,
  onPick,
  keepFocus = false,
  rowClasses = DEFAULT_ROW_CLASSES,
  noticeTestId = PARTY_TEST_ID.NOTICE,
  truncatedTestId = PARTY_TEST_ID.TRUNCATED,
  noticeClassName = PARTY_STYLE.notice,
  indexOffset = 0,
  selectionMark = PARTY_SELECTION_MARK.CHECK,
}: PartyOptionListProps) {
  const highlight = selectionMark === PARTY_SELECTION_MARK.HIGHLIGHT;
  return (
    <>
      {notice ? (
        <div role="status" data-testid={noticeTestId} className={noticeClassName}>
          {notice}
        </div>
      ) : null}
      {parties.map((party, localIndex) => {
        const index = localIndex + indexOffset;
        const domId = partyOptionDomId(idPrefix, index);
        const checked = selectedIds?.has(party.id) ?? false;
        const active = index === activeIndex;
        return (
          <button
            key={party.id}
            id={domId}
            type="button"
            role="option"
            aria-selected={selectedIds ? checked : active}
            aria-labelledby={`${domId}-name`}
            aria-describedby={party.subtitle ? `${domId}-sub` : undefined}
            disabled={isDisabled?.(party) ?? false}
            {...{ [PARTY_OPTION_IDX_ATTR]: index }}
            onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
            onMouseEnter={() => onActiveIndexChange?.(index)}
            onClick={() => onPick(party, index)}
            className={`${rowClasses.option} ${
              highlight && checked
                ? PARTY_STYLE.optionSelected
                : active
                  ? rowClasses.active
                  : rowClasses.idle
            }`}
          >
            <PartyAvatar party={party} />
            <span className="min-w-0 flex-1">
              <span id={`${domId}-name`} className={PARTY_STYLE.name}>
                {party.name}
              </span>
              {party.subtitle ? (
                <span id={`${domId}-sub`} className={PARTY_STYLE.subtitle}>
                  {party.subtitle}
                </span>
              ) : null}
            </span>
            {checked && !highlight ? (
              <Check size={PARTY_CHECK_ICON_SIZE} className={PARTY_STYLE.check} aria-hidden />
            ) : null}
          </button>
        );
      })}
      {truncatedText ? (
        <div data-testid={truncatedTestId} className={noticeClassName}>
          {truncatedText}
        </div>
      ) : null}
    </>
  );
}
