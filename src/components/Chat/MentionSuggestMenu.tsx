/**
 * 输入框 `@` 同事候选下拉（从 ChatComposer 抽出，与 SkillSuggestMenu 对称）。
 *
 * - 候选行由统一选人框的列表层 `PartyOptionList` 渲染：头像 + 显示名
 *   （real_name → nickname → username）+ 副标题 org_hint（暂映射部门，没有就不显示）；
 * - 列表为空或加载失败时显示一行状态提示；结果被 UB 截断时在末尾提示输入更多字；
 * - 键盘高亮由输入框的按键处理器驱动（焦点留在编辑区），这里只按 activeIdx 显示。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CascaderShell } from "../../shared/ui/overlay";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_ACTIVE,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "./dropdownStyles";
import type { ColleagueBrief } from "./colleagueMentions";
import type { MentionNotice } from "./useChatAutocomplete";
import { PARTY_I18N_NS } from "../../features/collab/party-picker/constants";
import { PartyOptionList } from "../../features/collab/party-picker/PartyOptionList";
import { partyFromColleague } from "../../features/collab/party-picker/partyModel";

const MENTION_ROW_CLASSES = {
  option: `${CHAT_DROPDOWN_OPTION} gap-2.5`,
  active: CHAT_DROPDOWN_OPTION_ACTIVE,
  idle: CHAT_DROPDOWN_OPTION_HOVER,
};
const MENTION_NOTICE_CLASS = "px-2.5 py-1.5 text-caption text-fg-subtle select-none";

const NOTICE_KEY: Record<MentionNotice, string> = {
  empty: "mention.empty",
  loadFailed: "mention.loadFailed",
};

interface MentionSuggestMenuProps {
  open: boolean;
  colleagues: ColleagueBrief[];
  notice: MentionNotice | null;
  truncated: boolean;
  activeIdx: number;
  panelRef: React.RefObject<HTMLDivElement | null>;
  onActiveIdxChange: (idx: number) => void;
  onPick: (colleague: ColleagueBrief) => void;
  onClose: () => void;
}

export function MentionSuggestMenu({
  open,
  colleagues,
  notice,
  truncated,
  activeIdx,
  panelRef,
  onActiveIdxChange,
  onPick,
  onClose,
}: MentionSuggestMenuProps) {
  const { t } = useTranslation("chat");
  const { t: tShare } = useTranslation(PARTY_I18N_NS);
  const parties = useMemo(() => colleagues.map(partyFromColleague), [colleagues]);
  return (
    <CascaderShell
      within="panel"
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      placement="top-start"
      role="listbox"
      offset={8}
      panelRef={panelRef}
      className={`w-80 overflow-y-auto overscroll-contain ${CHAT_DROPDOWN_PANEL}`}
      style={{ maxHeight: "min(20rem, var(--overlay-available-height))" }}
      trigger={({ ref }) => (
        <span ref={ref} aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-0" />
      )}
    >
      <PartyOptionList
        parties={parties}
        activeIndex={activeIdx}
        idPrefix="mention"
        notice={notice ? t(NOTICE_KEY[notice]) : null}
        truncatedText={truncated ? t("mention.truncated") : null}
        onActiveIndexChange={onActiveIdxChange}
        onPick={(_party, idx) => onPick(colleagues[idx])}
        keepFocus
        rowClasses={MENTION_ROW_CLASSES}
        noticeTestId="mention-notice"
        truncatedTestId="mention-truncated"
        noticeClassName={MENTION_NOTICE_CLASS}
      />
      {colleagues.length > 0 && (
        <div data-testid="mention-share-notice" className={MENTION_NOTICE_CLASS}>
          {tShare("send.mention.notice")} {tShare("common.adminVisibleNotice")}
        </div>
      )}
    </CascaderShell>
  );
}
