import { ChevronRight } from "../../../shared/ui/icons";
import { useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { StackedCardShell } from "../../../shared/ui/StackedCardShell";
import { EXAMPLE_CARD_KEY_ATTR, EXAMPLE_TODO_SLOT_ID } from "./constants";
import type { TodoCandidate } from "./todoCandidates";
import {
  TODO_EXPANDED_COLLAPSE_CLASS,
  TODO_EXPANDED_HEAD_CLASS,
  TODO_EXPANDED_MAX,
  TODO_EXPANDED_ROW_CLASS,
  TODO_KEY,
  TODO_LAYER_TONE_CLASS,
  TODO_SEE_ALL_CLASS,
  TODO_STACK_CLASS,
  TODO_TOGGLE_ICON_SIZE,
} from "./todoConstants";
import { TodoExampleCard } from "./TodoExampleCard";
import { revealExpandedRow } from "./todoMotion";
import type { TodoStack } from "./useTodoStack";

function TodoCard({
  stack,
  todo,
  count,
  top,
  stackable,
}: {
  stack: TodoStack;
  todo: TodoCandidate;
  count: number;
  top: boolean;
  stackable: boolean;
}) {
  const toggle = top && stackable && count > 1;
  return (
    <TodoExampleCard
      todo={todo}
      count={count}
      stack={toggle ? { expanded: stack.expanded, onToggle: stack.toggle } : null}
      busy={!!stack.busy[todo.id]}
      error={stack.errors[todo.id] ?? null}
      onOpen={() => stack.open(todo)}
      onAccept={() => stack.accept(todo)}
      onLater={() => stack.later(todo)}
      onDismissError={() => stack.dismissError(todo)}
    />
  );
}

export interface TodoSlotProps {
  stack: TodoStack;
  /** 这一档能不能叠成一摞（一列的窄档不叠）。 */
  stackable: boolean;
  /** 分屏窄栏横跨两列的类名。 */
  spanClass: string;
}

/** 卡位第一张：一件是普通待办卡，多件叠成一摞（复用 Skill 合集的堆叠外壳，层换成待办的浅蓝）。 */
export function TodoSlot({ stack, stackable, spanClass }: TodoSlotProps) {
  const top = stack.todos[0];
  if (!top) return null;
  const count = stack.todos.length;
  const stacked = stackable && count > 1;
  return (
    <div
      {...{ [EXAMPLE_CARD_KEY_ATTR]: EXAMPLE_TODO_SLOT_ID }}
      className={`${TODO_STACK_CLASS} ${spanClass}`}
      data-expanded={stack.expanded || undefined}
    >
      <StackedCardShell stacked={stacked} layerToneClass={TODO_LAYER_TONE_CLASS}>
        <TodoCard key={top.id} stack={stack} todo={top} count={count} top stackable={stackable} />
      </StackedCardShell>
    </div>
  );
}

export interface TodoExpandedRowProps {
  stack: TodoStack;
  /** 和卡片区同一套列数。 */
  gridClass: string;
}

/** 插在第一排后面的展开区：其余待办（不重复顶上那件），最多 8 件，多出的去待办列表看。 */
export function TodoExpandedRow({ stack, gridClass }: TodoExpandedRowProps) {
  const { t } = useTranslation("chat");
  const others = stack.todos.slice(1);
  const shown = others.slice(0, TODO_EXPANDED_MAX);
  const { rowRef } = stack;

  useLayoutEffect(() => {
    const row = rowRef.current;
    const cards = row ? [...row.querySelectorAll<HTMLElement>(`[${EXAMPLE_CARD_KEY_ATTR}]`)] : [];
    revealExpandedRow(row, cards);
    // 只在展开那一下播（rowRef 不会变）；之后件数变化走 FLIP。
  }, [rowRef]);

  return (
    <div ref={rowRef} className={TODO_EXPANDED_ROW_CLASS} data-testid="todo-expanded-row">
      <div className={TODO_EXPANDED_HEAD_CLASS}>
        <span>{t(TODO_KEY.expandedTitle, { count: others.length })}</span>
        <button
          type="button"
          className={TODO_EXPANDED_COLLAPSE_CLASS}
          onClick={() => void stack.collapse()}
        >
          {t(TODO_KEY.collapse)}
        </button>
      </div>
      <div className={gridClass}>
        {shown.map((todo) => (
          <div key={todo.id} {...{ [EXAMPLE_CARD_KEY_ATTR]: todo.id }}>
            <TodoCard stack={stack} todo={todo} count={1} top={false} stackable={false} />
          </div>
        ))}
      </div>
      {others.length > shown.length && (
        <button type="button" className={TODO_SEE_ALL_CLASS} onClick={stack.seeAll}>
          {t(TODO_KEY.seeAll)}
          <ChevronRight size={TODO_TOGGLE_ICON_SIZE} aria-hidden />
        </button>
      )}
    </div>
  );
}
