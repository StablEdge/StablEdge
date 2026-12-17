/**
 * 负责人面板里的一个类别：单选行（圆点 + 名称），选中时在下面原位展开该类别的内容。
 * 只有选中的那一个可 Tab 到（单选组的常规做法），组内用方向键切换。
 */
import type { KeyboardEvent, ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { ASSIGNEE_PANEL_KEY, ASSIGNEE_PANEL_REUSED_KEY, type PanelKind } from "./panelConstants";
import {
  PANEL_OPTION_BODY_CLASS,
  PANEL_OPTION_CLASS,
  PANEL_OPTION_HEAD_CLASS,
  PANEL_RADIO_CLASS,
  PANEL_RADIO_ON_CLASS,
} from "./panelStyles";

const KIND_LABEL_KEY: Record<PanelKind, string> = {
  self: ASSIGNEE_PANEL_REUSED_KEY.self,
  newThread: ASSIGNEE_PANEL_KEY.kind.newThread,
  existingThread: ASSIGNEE_PANEL_KEY.kind.existingThread,
  colleague: ASSIGNEE_PANEL_REUSED_KEY.colleague,
};

export interface PanelKindOptionProps {
  kind: PanelKind;
  checked: boolean;
  /** 选中的那一行拿到它，用来在面板打开 / 切换类别后接住焦点。 */
  buttonRef?: Ref<HTMLButtonElement>;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  /** 选中时展开的内容；没有内容（我自己）时不出展开区。 */
  children?: ReactNode;
}

export function PanelKindOption({
  kind,
  checked,
  buttonRef,
  onSelect,
  onKeyDown,
  children,
}: PanelKindOptionProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className={PANEL_OPTION_CLASS} data-kind={kind}>
      <button
        ref={buttonRef}
        type="button"
        role="radio"
        aria-checked={checked}
        tabIndex={checked ? 0 : -1}
        className={PANEL_OPTION_HEAD_CLASS}
        onClick={onSelect}
        onKeyDown={onKeyDown}
      >
        <span aria-hidden="true" className={checked ? PANEL_RADIO_ON_CLASS : PANEL_RADIO_CLASS} />
        <span>{t(KIND_LABEL_KEY[kind])}</span>
      </button>
      {checked && children ? <div className={PANEL_OPTION_BODY_CLASS}>{children}</div> : null}
    </div>
  );
}
