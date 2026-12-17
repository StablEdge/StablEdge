import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import {
  HARNESS_STOP_KIND,
  type HarnessStopKind,
  type StoredPlan,
} from "../../../entities/chat/types";
import { HarnessInterruptedCard } from "./HarnessInterruptedCard";

function planWith(stopKind?: HarnessStopKind): StoredPlan {
  return {
    plan_id: "plan-1",
    title: "Demo",
    summary: "",
    todos: [{ id: "t1", content: "整理报表", status: "in_progress" }],
    harnessResume: {
      schemaVersion: 1,
      planId: "plan-1",
      revision: 2,
      lifecycle: "active",
      resumable: true,
      interrupted: true,
      currentTodoIndex: 0,
      ...(stopKind ? { stopKind } : {}),
    },
  };
}

function renderCard(plan: StoredPlan) {
  return render(
    <HarnessInterruptedCard plan={plan} busy={false} onResume={vi.fn()} onAbandon={vi.fn()} />,
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("HarnessInterruptedCard", () => {
  // 统一卡片 S6：等待中的状态读状态表；12-01 起等待中卡头不挂「待确认」，标题已写「等你回复」。
  it("暂停：显示「未完成 · 等你回复」，不挂「待确认」，按钮保留", () => {
    renderCard(planWith(HARNESS_STOP_KIND.PAUSED));
    expect(screen.getByText("Complex 任务未完成 · 等你回复")).toBeInTheDocument();
    expect(screen.queryByText("待确认")).toBeNull();
    expect(screen.getByTestId("harness-interrupted-card").dataset.decisionStatus).toBe("waiting");
    expect(screen.queryByText("已中断")).toBeNull();
    expect(screen.getByRole("button", { name: /继续当前任务/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "放弃任务" })).toBeInTheDocument();
  });

  it("没有 stopKind 的旧数据按暂停显示", () => {
    renderCard(planWith());
    expect(screen.getByText("Complex 任务未完成 · 等你回复")).toBeInTheDocument();
    expect(screen.getByTestId("harness-interrupted-card").dataset.decisionStatus).toBe("waiting");
  });

  it("中断：保留原有「已中断」文案", () => {
    renderCard(planWith(HARNESS_STOP_KIND.INTERRUPTED));
    expect(screen.getByText("Complex 任务已中断")).toBeInTheDocument();
    expect(screen.getByText("已中断")).toBeInTheDocument();
    expect(screen.getByTestId("harness-interrupted-card").dataset.decisionStatus).toBe(
      "interrupted",
    );
  });
});
