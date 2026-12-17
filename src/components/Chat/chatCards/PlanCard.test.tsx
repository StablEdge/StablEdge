import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { PlanTodo, StoredPlan } from "../../../entities/chat/types";
import { PlanCard } from "./PlanCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "plan.todo.reviewing": "验收中",
        "plan.todo.revisionRequired": "需整改",
        "plan.todo.completedUnverified": "未验证完成",
        "plan.status.executing": "执行中",
        "plan.status.completed": "已完成",
        "plan.steps": "步骤",
      })[key] ?? key,
  }),
}));

function renderStatus(status: PlanTodo["status"]) {
  const plan: StoredPlan = {
    plan_id: `plan-${status}`,
    title: "Complex plan",
    summary: "",
    status: "executing",
    todos: [{ id: "todo-1", content: "Implement change", status }],
  };
  return render(<PlanCard plan={plan} />);
}

describe("PlanCard Harness v2 statuses", () => {
  it.each([
    ["awaiting_review", "验收中"],
    ["revision_required", "需整改"],
    ["completed_unverified", "未验证完成"],
  ] as const)("renders %s as a visible intermediate/degraded state", (status, label) => {
    renderStatus(status);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("uses the normal success check only for Reviewer-completed todos", () => {
    const completed = renderStatus("completed");
    expect(completed.container.querySelector(".lucide-check")).toBeTruthy();
    expect(completed.container.querySelector('[data-status-tone="off"]')).toBeFalsy();
    completed.unmount();

    // 未经复核的完成项不只靠图标：标题行带一个灰色「未验证」状态标签。
    const unverified = renderStatus("completed_unverified");
    expect(unverified.container.querySelector('[data-status-tone="off"]')).toBeTruthy();
  });
});

describe("PlanCard Harness 折叠", () => {
  const executingPlan: StoredPlan = {
    plan_id: "plan-collapse",
    title: "桌面文件整理",
    summary: "扫描、分类并校验文件",
    status: "executing",
    todos: [
      {
        id: "todo-1",
        content: "创建分类文件夹结构",
        status: "in_progress",
      },
    ],
    executionTodos: {
      "todo-1": [
        {
          id: "sub-1",
          content: "创建图片目录",
          activeForm: "正在创建图片目录",
          status: "in_progress",
        },
        {
          id: "sub-2",
          content: "创建文档目录",
          activeForm: "正在创建文档目录",
          status: "pending",
        },
      ],
    },
  };

  it("允许完整收起大卡片，并在标题区展示当前执行的大项", async () => {
    const user = userEvent.setup();
    render(<PlanCard plan={executingPlan} />);

    const header = screen.getByRole("button", { name: /桌面文件整理/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    await user.click(header);

    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("创建分类文件夹结构")).toBeInTheDocument();
    expect(screen.queryByText("创建文档目录")).not.toBeInTheDocument();
  });

  it("允许单独收起子 Todo，并展示当前执行的子项", async () => {
    const user = userEvent.setup();
    render(<PlanCard plan={executingPlan} />);

    const toggle = screen.getByRole("button", { name: "创建分类文件夹结构" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("正在创建图片目录")).toBeInTheDocument();
    expect(screen.queryByText("创建文档目录")).not.toBeInTheDocument();
  });

  it("大项完成时自动收起其子 Todo，并展示大项名称", () => {
    const { rerender } = render(<PlanCard plan={executingPlan} />);
    rerender(
      <PlanCard
        plan={{
          ...executingPlan,
          todos: [{ ...executingPlan.todos[0], status: "completed" }],
          executionTodos: {
            "todo-1": [
              {
                id: "sub-1",
                content: "创建图片目录",
                activeForm: "正在创建图片目录",
                status: "completed",
              },
            ],
          },
        }}
      />,
    );

    const subTodoToggle = screen
      .getAllByRole("button", { name: "创建分类文件夹结构" })
      .find((button) => button.hasAttribute("aria-expanded"));
    expect(subTodoToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByRole("button", { name: "创建分类文件夹结构" })).toHaveLength(1);
    expect(screen.queryByText("创建图片目录")).not.toBeInTheDocument();
  });
});

describe("PlanCard 卡内修改", () => {
  const awaitingPlan: StoredPlan = {
    plan_id: "plan-revise",
    title: "Revise me",
    summary: "",
    status: "awaiting_confirmation",
    todos: [{ id: "todo-1", content: "Step", status: "pending" }],
  };

  it("在卡内输入修改说明并提交，回调收到方案与说明", async () => {
    const user = userEvent.setup();
    const onRevise = vi.fn();
    render(<PlanCard plan={awaitingPlan} onRevise={onRevise} />);

    await user.click(screen.getByRole("button", { name: "plan.revise" }));
    const submit = screen.getByRole("button", { name: "plan.reviseSubmit" });
    expect(submit).toBeDisabled();
    await user.type(screen.getByPlaceholderText("plan.revisePlaceholder"), "  merge steps  ");
    await user.click(submit);

    expect(onRevise).toHaveBeenCalledWith(awaitingPlan, "merge steps", {});
  });

  it("被修改替代的旧卡不再渲染执行 / 修改按钮", () => {
    render(<PlanCard plan={{ ...awaitingPlan, status: "superseded" }} onExecute={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "plan.execute" })).toBeNull();
    expect(screen.queryByRole("button", { name: "plan.revise" })).toBeNull();
    expect(screen.getByText("plan.status.superseded")).toBeInTheDocument();
  });

  it("取消后回到执行 / 修改按钮", async () => {
    const user = userEvent.setup();
    render(<PlanCard plan={awaitingPlan} onRevise={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "plan.revise" }));
    await user.click(screen.getByRole("button", { name: "plan.reviseCancel" }));
    expect(screen.getByRole("button", { name: "plan.execute" })).toBeInTheDocument();
  });
});
