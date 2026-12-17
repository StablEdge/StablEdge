import { ChevronDown, ChevronUp, Loader2 } from "../../../shared/ui/icons";
import type { KeyboardEvent, MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { colleagueInfoOf } from "../../issues/colleague/kindGuards";
import type { TaskActionErrorText } from "../../issues/colleague/taskActionError";
import { ISSUE_I18N_NS } from "../../issues/constants";
import { sourceI18nId } from "../../issues/platformSource";
import { todoTitle, type TodoCandidate } from "./todoCandidates";
import {
  TODO_ACTIONS_CLASS,
  TODO_BADGE_CLASS,
  TODO_CARD_CLASS,
  TODO_ERROR_CLASS,
  TODO_ERROR_NO_ISSUE_KEY,
  TODO_ICON_SIZE,
  TODO_INTAKE_SOURCE_KEY_PREFIX,
  TODO_KEY,
  TODO_SOURCE_LINE_CLASS,
  TODO_SPIN_CLASS,
  TODO_TITLE_CLASS,
  TODO_TOGGLE_CLASS,
  TODO_TOGGLE_ICON_SIZE,
} from "./todoConstants";

type Translate = (key: string, options?: Record<string, string>) => string;

/** 「待办 · 张三派来 / Agent 建议 / GitHub / 李四没接，退回给你」。 */
function todoSourceLabel(todo: TodoCandidate, t: Translate): string {
  switch (todo.kind) {
    case "offer": {
      const name = todo.offer.assignerName.trim();
      return name ? t(TODO_KEY.offer, { name }) : t(TODO_KEY.offerAnonymous);
    }
    case "intake":
      return todo.item.agent
        ? t(TODO_KEY.agent)
        : t(`${TODO_INTAKE_SOURCE_KEY_PREFIX}${sourceI18nId(todo.item.source)}`);
    case "declined": {
      const name = colleagueInfoOf(todo.issue)?.assigneeDisplay.trim() ?? "";
      return name ? t(TODO_KEY.declined, { name }) : t(TODO_KEY.declinedAnonymous);
    }
  }
}

export interface TodoStackToggle {
  expanded: boolean;
  onToggle: () => void;
}

export interface TodoExampleCardProps {
  todo: TodoCandidate;
  /** 摞里一共几件；大于 1 时右上角写「N 件」。 */
  count: number;
  /** 只有摞顶有：左下角「展开 / 收起」，点卡片本身也是切换。 */
  stack: TodoStackToggle | null;
  busy: boolean;
  error: TaskActionErrorText | null;
  /** 点卡片本身（不是摞顶时）：打开详情。 */
  onOpen: () => void;
  /** 「接收」：一键交出或先弹确认框；只能本人做的是「去看看」。 */
  onAccept: () => void;
  onLater: () => void;
  onDismissError: () => void;
}

const stop = (event: MouseEvent) => event.stopPropagation();

/** 一件待办：来源、标题（两行）、「稍后 / 接收」；接收中转圈，失败时写原因并给「重试 / 关闭」。 */
export function TodoExampleCard({
  todo,
  count,
  stack,
  busy,
  error,
  onOpen,
  onAccept,
  onLater,
  onDismissError,
}: TodoExampleCardProps) {
  const { t } = useTranslation("chat");
  const { t: tPages } = useTranslation(ISSUE_I18N_NS);
  const title = todoTitle(todo);
  const activate = stack ? stack.onToggle : onOpen;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  };
  // 接受了同事的任务、本机待办没建好：重试会再接一次，换成「去看看」。
  const viewInstead = error?.key === TODO_ERROR_NO_ISSUE_KEY;
  const acceptLabel = todo.accept === "view" ? t(TODO_KEY.view) : t(TODO_KEY.accept);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={title}
      aria-expanded={stack ? stack.expanded : undefined}
      aria-busy={busy || undefined}
      data-todo-card={todo.id}
      className={TODO_CARD_CLASS}
      onClick={activate}
      onKeyDown={onKeyDown}
    >
      <div className={TODO_SOURCE_LINE_CLASS}>
        <span className="truncate">
          {t(TODO_KEY.sourceLine, { source: todoSourceLabel(todo, t) })}
        </span>
        {count > 1 && <span className={TODO_BADGE_CLASS}>{t(TODO_KEY.badge, { count })}</span>}
      </div>
      <p className={TODO_TITLE_CLASS}>{title}</p>
      {error && (
        <p className={TODO_ERROR_CLASS} role="alert">
          {tPages(error.key, { detail: error.detail })}
        </p>
      )}
      <div className={TODO_ACTIONS_CLASS} onClick={stop}>
        {stack ? (
          <button type="button" className={TODO_TOGGLE_CLASS} onClick={stack.onToggle}>
            {stack.expanded ? t(TODO_KEY.collapse) : t(TODO_KEY.expand)}
            {stack.expanded ? (
              <ChevronUp size={TODO_TOGGLE_ICON_SIZE} aria-hidden />
            ) : (
              <ChevronDown size={TODO_TOGGLE_ICON_SIZE} aria-hidden />
            )}
          </button>
        ) : (
          <span className="mr-auto" />
        )}
        {busy ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            disabled
            icon={<Loader2 size={TODO_ICON_SIZE} className={TODO_SPIN_CLASS} aria-hidden />}
          >
            {t(TODO_KEY.accepting)}
          </ActionButton>
        ) : error ? (
          <>
            <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onDismissError}>
              {t(TODO_KEY.dismiss)}
            </ActionButton>
            <ActionButton
              variant={ACTION_BUTTON_VARIANT.PRIMARY}
              onClick={viewInstead ? onOpen : onAccept}
            >
              {viewInstead ? t(TODO_KEY.view) : t(TODO_KEY.retry)}
            </ActionButton>
          </>
        ) : (
          <>
            <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onLater}>
              {t(TODO_KEY.later)}
            </ActionButton>
            <ActionButton variant={ACTION_BUTTON_VARIANT.PRIMARY} onClick={onAccept}>
              {acceptLabel}
            </ActionButton>
          </>
        )}
      </div>
    </div>
  );
}
