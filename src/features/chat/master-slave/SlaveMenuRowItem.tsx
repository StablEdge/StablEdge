import type { PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { STATUS_TEXT_TONE_CLASS } from "../../../shared/ui/statusDot";
import { LinkStatusDot } from "./LinkStatusDots";
import { QuestionPendingCount } from "./question/QuestionPendingBadge";
import type { SlaveMenuRow } from "./useSlaveMenuRows";
import {
  LINK_DOT_STATUS_TONE,
  LINK_DOT_TONE_LABEL_KEY,
  SLAVE_MENU_ACTIVE_CLASS,
  SLAVE_MENU_CHIP_CLASS,
  SLAVE_MENU_CHIP_SOFT_CLASS,
  SLAVE_MENU_ROW_CLASS,
  SLAVE_MENU_ROW_CLOSED_TITLE_CLASS,
  SLAVE_MENU_ROW_IDLE_CLASS,
} from "./constants";

export interface SlaveMenuRowItemProps {
  row: SlaveMenuRow;
  /** 当前正在看的协作对话：整行高亮。 */
  active: boolean;
  /** 已在本栏打开为标签；没打开的标题用 muted。 */
  open: boolean;
  onSelect: () => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
}

/** 下拉里的一行协作对话：状态点、标题、待答数、状态 chip；整行可拖（无手柄）。 */
export function SlaveMenuRowItem({
  row,
  active,
  open,
  onSelect,
  onPointerDown,
}: SlaveMenuRowItemProps) {
  const { t } = useTranslation("chat");
  const status = LINK_DOT_STATUS_TONE[row.tone];
  return (
    <button
      type="button"
      role="menuitem"
      aria-current={active || undefined}
      data-testid="slave-menu-item"
      data-slave-id={row.id}
      data-open={open || undefined}
      className={`${SLAVE_MENU_ROW_CLASS} ${active ? SLAVE_MENU_ACTIVE_CLASS : SLAVE_MENU_ROW_IDLE_CLASS}`}
      onClick={onSelect}
      onPointerDown={onPointerDown}
      onDragStart={(event) => event.preventDefault()}
    >
      <LinkStatusDot tone={row.tone} />
      <span
        data-testid="slave-menu-item-title"
        className={`min-w-0 flex-1 truncate ${open || active ? "" : SLAVE_MENU_ROW_CLOSED_TITLE_CLASS}`}
      >
        {row.title}
      </span>
      <QuestionPendingCount count={row.pending} muted />
      <span
        data-testid="slave-menu-item-chip"
        data-status-tone={status}
        className={`${SLAVE_MENU_CHIP_CLASS} ${SLAVE_MENU_CHIP_SOFT_CLASS[status]} ${STATUS_TEXT_TONE_CLASS[status]}`}
      >
        {t(LINK_DOT_TONE_LABEL_KEY[row.tone])}
      </span>
    </button>
  );
}
