import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../i18n";
import type { TodoItem } from "../../../entities/chat/types";
import { TodoProgressBar } from "./TodoProgressBar";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const todos: TodoItem[] = [
  { id: "1", content: "读代码", activeForm: "正在读代码", status: "completed" },
  { id: "2", content: "改样式", activeForm: "正在改样式", status: "in_progress" },
  { id: "3", content: "补测试", activeForm: "正在补测试", status: "pending" },
];

describe("TodoProgressBar", () => {
  it("renders nothing without an unfinished list", () => {
    const { container } = render(<TodoProgressBar todos={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("starts collapsed, titled with the current step and the done count", () => {
    render(<TodoProgressBar todos={todos} />);

    const header = screen.getByRole("button", { name: /正在改样式/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(header).toHaveTextContent("1/3");
    expect(screen.queryByText("补测试")).not.toBeInTheDocument();
  });

  it("expands to show the whole list", async () => {
    const user = userEvent.setup();
    render(<TodoProgressBar todos={todos} />);

    await user.click(screen.getByRole("button", { name: /正在改样式/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("读代码")).toHaveClass("line-through");
    expect(screen.getByText("补测试")).toBeInTheDocument();
  });

  it("falls back to the waiting text when no step is in progress", () => {
    render(
      <TodoProgressBar todos={todos.map((todo) => ({ ...todo, status: "pending" as const }))} />,
    );
    expect(screen.getByRole("button", { name: /0\/3/ })).toBeInTheDocument();
  });
});
