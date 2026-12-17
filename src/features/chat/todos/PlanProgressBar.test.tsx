import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../i18n";
import type { StoredPlan } from "../../../entities/chat/types";
import { PlanProgressBar } from "./PlanProgressBar";
import { PlanDockAnchor } from "./PlanDockAnchor";
import { usePlanDockStore } from "./planDockStore";

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  usePlanDockStore.setState({ expandedPlanId: null });
});

const plan: StoredPlan = {
  plan_id: "p1",
  title: "多租户登录重构",
  summary: "按租户隔离会话与鉴权",
  status: "executing",
  todos: [
    { id: "t1", content: "梳理登录链路", status: "completed" },
    { id: "t2", content: "改造会话存储", status: "awaiting_review" },
    { id: "t3", content: "补齐单元测试", status: "pending" },
  ],
  executionTodos: {
    t2: [{ id: "e1", content: "迁移表结构", activeForm: "正在迁移表结构", status: "in_progress" }],
    t3: [{ id: "e2", content: "不该显示", activeForm: "不该显示", status: "pending" }],
  },
} as StoredPlan;

describe("PlanProgressBar", () => {
  it("renders nothing without an executing plan", () => {
    const { container } = render(<PlanProgressBar plan={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("starts collapsed with title, current step and progress", () => {
    render(<PlanProgressBar plan={plan} />);
    const header = screen.getByRole("button", { name: /多租户登录重构/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(header).toHaveTextContent("改造会话存储");
    expect(header).toHaveTextContent("1/3");
    expect(screen.queryByText("补齐单元测试")).not.toBeInTheDocument();
  });

  it("expands to steps, review tag and running step's execution todos", async () => {
    const user = userEvent.setup();
    render(<PlanProgressBar plan={plan} />);
    await user.click(screen.getByRole("button", { name: /多租户登录重构/ }));
    expect(screen.getByText("按租户隔离会话与鉴权")).toBeInTheDocument();
    expect(screen.getByText("梳理登录链路")).toHaveClass("line-through");
    expect(screen.getByText("验收中")).toBeInTheDocument();
    expect(screen.getByText("正在迁移表结构")).toBeInTheDocument();
    expect(screen.queryByText("不该显示")).not.toBeInTheDocument();
  });

  it("the in-flow anchor expands the docked row", async () => {
    const user = userEvent.setup();
    render(
      <>
        <PlanDockAnchor plan={plan} />
        <PlanProgressBar plan={plan} />
      </>,
    );
    await user.click(screen.getByTestId("plan-dock-anchor"));
    expect(screen.getByRole("button", { name: /改造会话存储/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});
