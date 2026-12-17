import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { DecisionStrip, type DecisionStripProps } from "./DecisionStrip";

beforeAll(async () => {
  await initI18n("zh-CN");
});

function renderStrip(patch: Partial<DecisionStripProps> = {}) {
  const props: DecisionStripProps = {
    count: 3,
    hint: "3 件事等你确定",
    current: { title: "代码执行确认", summary: "npm run build" },
    index: 0,
    total: 3,
    collapsed: false,
    holding: false,
    onToggle: vi.fn(),
    onPrev: vi.fn(),
    onNext: vi.fn(),
    onLocate: vi.fn(),
    ...patch,
  };
  render(<DecisionStrip {...props} />);
  return props;
}

const strip = () => screen.getByTestId("pending-decision-strip");

describe("DecisionStrip", () => {
  it("A 中性细条：雾块底，颜色只在「待确认」标签上，标签与卡头同款（等待圆点，不带图标）", () => {
    renderStrip();
    expect(strip()).toHaveClass("bg-chat-block", "rounded-chat-block");
    expect(strip().outerHTML).not.toMatch(/warning|yellow|amber|border/);
    const tag = screen.getByText("3 件待确认");
    expect(tag).toHaveAttribute("data-status-tone", "wait");
    expect(tag.querySelector('[aria-hidden="true"]')).toHaveClass("ring-current");
    expect(tag.querySelector("svg")).toBeNull();
  });

  it("展开：当前卡「标题 · 摘要」+ 位置 + 上一条 / 下一条，各自回调", async () => {
    const props = renderStrip({ index: 1 });
    expect(screen.getByTestId("pending-decision-current")).toHaveTextContent(
      "代码执行确认 · npm run build",
    );
    expect(screen.getByTestId("pending-decision-position")).toHaveTextContent("2/3");
    await userEvent.click(screen.getByRole("button", { name: "上一条" }));
    await userEvent.click(screen.getByRole("button", { name: "下一条" }));
    await userEvent.click(screen.getByTestId("pending-decision-current"));
    expect(props.onPrev).toHaveBeenCalledTimes(1);
    expect(props.onNext).toHaveBeenCalledTimes(1);
    expect(props.onLocate).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("pending-decision-view")).toBeNull();
  });

  it("摘要为空时不出分隔点", () => {
    renderStrip({ current: { title: "需要你回答", summary: "" } });
    expect(screen.getByTestId("pending-decision-current").textContent).toBe("需要你回答");
  });

  it("只有一张：不出位置和上一条 / 下一条，出「查看」", async () => {
    const onView = vi.fn();
    renderStrip({ count: 1, total: 1, onView });
    expect(screen.queryByTestId("pending-decision-position")).toBeNull();
    expect(screen.queryByRole("button", { name: "下一条" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "查看" }));
    expect(onView).toHaveBeenCalledTimes(1);
  });

  it("没有可定位的条目也没给「查看」时，只剩标签和折叠箭头", () => {
    renderStrip({ current: null, total: 0 });
    expect(screen.queryByTestId("pending-decision-current")).toBeNull();
    expect(screen.queryByTestId("pending-decision-view")).toBeNull();
    expect(screen.getByTestId("pending-decision-toggle")).toBeInTheDocument();
  });

  it("收起：只剩状态标签和折叠箭头，箭头文案是「展开提醒」", async () => {
    const props = renderStrip({ collapsed: true });
    expect(strip()).toHaveAttribute("data-collapsed", "true");
    expect(screen.getByText("3 件待确认")).toBeInTheDocument();
    expect(screen.queryByTestId("pending-decision-current")).toBeNull();
    expect(screen.queryByTestId("pending-decision-position")).toBeNull();
    const toggle = screen.getByRole("button", { name: "展开提醒" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(props.onToggle).toHaveBeenCalledTimes(1);
  });

  it("展开时箭头文案是「收起提醒」", () => {
    renderStrip();
    expect(screen.getByRole("button", { name: "收起提醒" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("隐身占位：读屏跳过、不可交互，并带上调用方给的占位样式", () => {
    renderStrip({ holding: true, className: "invisible pointer-events-none" });
    expect(strip()).toHaveAttribute("data-reserved", "true");
    expect(strip()).toHaveAttribute("aria-hidden", "true");
    expect(strip()).toHaveClass("invisible");
  });
});
