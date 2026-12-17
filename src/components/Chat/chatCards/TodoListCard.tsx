import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Circle, ListTodo, Loader2 } from "../../../shared/ui/icons";
import type { TodoItem } from "../../../entities/chat/types";
import { StatusTag } from "../../../shared/ui/StatusTag";
import {
  CHAT_BLOCK_ICON_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_LIST_ICON_CLASS,
  CHAT_LIST_ICON_NOW_CLASS,
  CHAT_LIST_ICON_SIZE,
  CHAT_LIST_ICON_SPIN_CLASS,
  CHAT_LIST_ROW_CLASS,
  CHAT_LIST_ROW_DONE_CLASS,
  CHAT_LIST_ROW_NOW_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import { ChatTaskCardHeader, ChatTaskCardProgress, ChatTaskCardShell } from "./ChatTaskCardShell";
import { getTodoCollapsedText } from "./TodoListCard.logic";

interface TodoListCardProps {
  todos: TodoItem[];
  /** 所在轮次已结束：进行中的行改用静态图标，不再转圈。 */
  turnEnded?: boolean;
}

export function TodoListCard({ todos, turnEnded = false }: TodoListCardProps) {
  const { t } = useTranslation("chat");
  const doneCount = todos.filter((t) => t.status === "completed").length;
  const total = todos.length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  const allDone = doneCount === total && total > 0;
  const activeTodo = todos.find((todo) => todo.status === "in_progress") ?? null;
  const [collapsed, setCollapsed] = useState(allDone);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) return;
    setCollapsed(allDone);
  }, [allDone]);

  const title = activeTodo ? activeTodo.activeForm || activeTodo.content : t("todo.title");

  return (
    <ChatTaskCardShell>
      <ChatTaskCardHeader
        icon={<ListTodo size={CHAT_BLOCK_ICON_SIZE} className={CHAT_BLOCK_ICON_CLASS} />}
        title={<span title={title}>{title}</span>}
        titleClassName="min-w-0 truncate text-caption font-semibold text-fg-secondary"
        onToggle={() => {
          userToggledRef.current = true;
          setCollapsed((value) => !value);
        }}
        expanded={!collapsed}
        trailing={
          <>
            <span className="font-mono text-caption tabular-nums text-fg-muted">
              {doneCount}/{total}
            </span>
            {allDone && <StatusTag tone="ok">{t("tool.status.done")}</StatusTag>}
            {!allDone && (doneCount > 0 || activeTodo) && (
              <StatusTag tone="run">{t("tool.status.inProgress")}</StatusTag>
            )}
            <ChevronDown
              size={CHAT_BUTTON_ICON_SIZE}
              className={`text-fg-muted transition-transform ${collapsed ? "-rotate-90" : ""}`}
            />
          </>
        }
      />
      {collapsed && !activeTodo && (
        <div className="px-4 py-2 text-caption text-fg-muted">
          <span className="block truncate">{getTodoCollapsedText(todos)}</span>
        </div>
      )}
      <ChatTaskCardProgress value={pct} complete={allDone} />
      {!collapsed && (
        <div className="pb-1">
          {todos.map((todo) => {
            const isActive = todo.status === "in_progress";
            const isDone = todo.status === "completed";
            return (
              <div
                key={todo.id}
                className={`${CHAT_LIST_ROW_CLASS} ${
                  isActive ? CHAT_LIST_ROW_NOW_CLASS : isDone ? CHAT_LIST_ROW_DONE_CLASS : ""
                }`}
              >
                {isDone ? (
                  <Check size={CHAT_LIST_ICON_SIZE} className={CHAT_LIST_ICON_CLASS} />
                ) : isActive && turnEnded ? (
                  <Circle size={CHAT_LIST_ICON_SIZE} className={CHAT_LIST_ICON_NOW_CLASS} />
                ) : isActive ? (
                  <Loader2
                    size={CHAT_LIST_ICON_SIZE}
                    className={`${CHAT_LIST_ICON_SPIN_CLASS} ${CHAT_LIST_ICON_NOW_CLASS}`}
                  />
                ) : (
                  <Circle size={CHAT_LIST_ICON_SIZE} className={CHAT_LIST_ICON_CLASS} />
                )}
                <span className="min-w-0">{isActive ? todo.activeForm : todo.content}</span>
              </div>
            );
          })}
        </div>
      )}
    </ChatTaskCardShell>
  );
}
