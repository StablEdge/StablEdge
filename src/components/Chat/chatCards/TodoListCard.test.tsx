import { describe, expect, it, beforeAll } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../i18n";
import type { TodoItem } from "../../../entities/chat/types";
import { TodoListCard } from "./TodoListCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const runningTodos: TodoItem[] = [
  {
    id: "todo-1",
    content: "实现 sticky",
    activeForm: "正在实现 sticky",
    status: "in_progress",
  },
  {
    id: "todo-2",
    content: "补测试",
    activeForm: "正在补测试",
    status: "pending",
  },
];

const completedTodos: TodoItem[] = runningTodos.map((todo) => ({
  ...todo,
  status: "completed",
}));

describe("TodoListCard", () => {
  it("expands by default while work is in progress and titles itself with the current step", () => {
    render(<TodoListCard todos={runningTodos} />);

    const header = screen.getByRole("button", { name: /正在实现 sticky/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("任务进度")).not.toBeInTheDocument();
    expect(screen.getByText("补测试")).toBeInTheDocument();
  });

  it("can be collapsed while running, keeping the current step in the title", async () => {
    const user = userEvent.setup();
    render(<TodoListCard todos={runningTodos} />);

    const header = screen.getByRole("button", { name: /正在实现 sticky/ });
    await user.click(header);

    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("补测试")).not.toBeInTheDocument();
    expect(screen.getAllByText("正在实现 sticky")).toHaveLength(1);
  });

  it("collapses by default when all todos are completed", () => {
    render(<TodoListCard todos={completedTodos} />);

    expect(screen.getByRole("button", { name: /任务进度/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText("全部完成")).toBeInTheDocument();
    expect(screen.queryByText("实现 sticky")).not.toBeInTheDocument();
  });

  it("respects manual expansion after todos are completed", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TodoListCard todos={completedTodos} />);

    await user.click(screen.getByRole("button", { name: /任务进度/ }));
    rerender(<TodoListCard todos={completedTodos} />);

    expect(screen.getByRole("button", { name: /任务进度/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("实现 sticky")).toBeInTheDocument();
  });

  it("keeps spinning the in-progress row while the turn is still running", () => {
    const { container } = render(<TodoListCard todos={runningTodos} turnEnded={false} />);

    const spinner = container.querySelector(".animate-spin");
    expect(spinner).not.toBeNull();
    expect(spinner).toHaveClass("reduce-motion:animate-none");
  });

  it("stops spinning the in-progress row once the turn has ended", () => {
    const { container } = render(<TodoListCard todos={runningTodos} turnEnded />);

    expect(container.querySelector(".animate-spin")).toBeNull();
    // 标题与进行中行都还在，只是图标不转。
    expect(screen.getAllByText("正在实现 sticky")).toHaveLength(2);
  });
});
