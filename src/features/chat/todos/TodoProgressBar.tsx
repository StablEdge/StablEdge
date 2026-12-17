import { useTranslation } from "react-i18next";
import { Check, Circle, ListTodo, Loader2 } from "../../../shared/ui/icons";
import type { TodoItem } from "../../../entities/chat/types";
import { getTodoCollapsedText } from "../../../components/Chat/chatCards/TodoListCard.logic";
import {
  DOCK_LIST_ICON,
  DOCK_LIST_ICON_NOW,
  DOCK_LIST_ICON_SIZE,
  DOCK_LIST_ROW,
  DOCK_LIST_ROW_NOW,
  DOCK_LIST_TEXT,
  DOCK_LIST_TEXT_DONE,
  DOCK_LIST_TEXT_NOW,
  DockProgress,
} from "../composerDock";
import { DOCK_CHIP_ICON_SIZE } from "../dock-chips/constants";
import { DockChip } from "../dock-chips/DockChip";

/**
 * 停靠条里的待办胶囊：整段对话最后一张还没打完勾的 todo 清单。
 * 胶囊露「待办 n/m 进度 · 当前步骤」，泡泡里看整张清单。
 */
export function TodoProgressBar({ todos }: { todos: TodoItem[] | null | undefined }) {
  const { t } = useTranslation("chat");
  if (!todos || todos.length === 0) return null;

  const doneCount = todos.filter((todo) => todo.status === "completed").length;
  const activeTodo = todos.find((todo) => todo.status === "in_progress");
  const title = activeTodo
    ? activeTodo.activeForm || activeTodo.content
    : getTodoCollapsedText(todos);
  const count = `${doneCount}/${todos.length}`;
  const progress = <DockProgress done={doneCount} total={todos.length} />;

  return (
    <DockChip
      kind="todo"
      testId="todo-progress"
      icon={<ListTodo size={DOCK_CHIP_ICON_SIZE} />}
      segments={[
        { id: "title", content: t("dock.kind.todo") },
        { id: "count", content: count },
        { id: "progress", content: progress },
        { id: "step", content: title, secondary: true, title },
      ]}
      bubble={{
        title: t("todo.title"),
        end: (
          <>
            {progress}
            <span>{count}</span>
          </>
        ),
      }}
    >
      <ul className="space-y-0.5">
        {todos.map((todo) => {
          const isActive = todo.status === "in_progress";
          const isDone = todo.status === "completed";
          return (
            <li key={todo.id} className={`${DOCK_LIST_ROW} ${isActive ? DOCK_LIST_ROW_NOW : ""}`}>
              {isDone ? (
                <Check size={DOCK_LIST_ICON_SIZE} className={DOCK_LIST_ICON} />
              ) : isActive ? (
                <Loader2
                  size={DOCK_LIST_ICON_SIZE}
                  className={`animate-spin ${DOCK_LIST_ICON_NOW}`}
                />
              ) : (
                <Circle size={DOCK_LIST_ICON_SIZE} className={DOCK_LIST_ICON} />
              )}
              <span
                className={`min-w-0 ${
                  isDone ? DOCK_LIST_TEXT_DONE : isActive ? DOCK_LIST_TEXT_NOW : DOCK_LIST_TEXT
                }`}
              >
                {isActive ? todo.activeForm || todo.content : todo.content}
              </span>
            </li>
          );
        })}
      </ul>
    </DockChip>
  );
}
