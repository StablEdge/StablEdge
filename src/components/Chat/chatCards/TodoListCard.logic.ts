import type { TodoItem } from "../../../entities/chat/types";
import { tChat } from "../../../i18n/t";
import { TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH } from "../constants";

export function truncateActiveForm(text: string): string {
  if (text.length <= TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH) return text;
  return `${text.slice(0, TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH)}...`;
}

export function getTodoCollapsedText(todos: TodoItem[]): string {
  const doneCount = todos.filter((todo) => todo.status === "completed").length;
  const allDone = doneCount === todos.length && todos.length > 0;
  const activeTodo = todos.find((todo) => todo.status === "in_progress") ?? null;
  if (activeTodo) return truncateActiveForm(activeTodo.activeForm || activeTodo.content);
  return allDone ? tChat("todo.allDone") : tChat("todo.waitingNext");
}
