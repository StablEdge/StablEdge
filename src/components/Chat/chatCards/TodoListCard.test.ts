import { describe, expect, it, beforeAll } from "vitest";
import type { TodoItem } from "../../../entities/chat/types";
import { initI18n } from "../../../i18n";
import { TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH } from "../constants";
import { getTodoCollapsedText, truncateActiveForm } from "./TodoListCard.logic";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const runningTodo: TodoItem = {
  id: "todo-1",
  content: "实现功能",
  activeForm: "正在实现功能",
  status: "in_progress",
};

describe("TodoListCard collapsed summary", () => {
  it("uses activeForm for the current in-progress item", () => {
    expect(getTodoCollapsedText([runningTodo])).toBe("正在实现功能");
  });

  it("shows all done when every item is completed", () => {
    expect(
      getTodoCollapsedText([{ ...runningTodo, status: "completed", activeForm: "完成实现功能" }]),
    ).toBe("全部完成");
  });

  it("truncates long active forms with the named limit", () => {
    const longText = "x".repeat(TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH + 1);
    expect(truncateActiveForm(longText)).toBe(
      `${"x".repeat(TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH)}...`,
    );
  });
});
