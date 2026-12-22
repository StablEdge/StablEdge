// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityIndicator } from "./ActivityIndicator";

describe("ActivityIndicator", () => {
  it("既不运行也无未读时不占位", () => {
    const { container } = render(<ActivityIndicator running={false} unread={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("只运行：转圈，无蓝点", () => {
    render(<ActivityIndicator running unread={false} runningLabel="正在运行" />);
    const box = screen.getByTestId("activity-indicator");
    expect(screen.getByRole("img", { name: "正在运行" })).toBeInTheDocument();
    expect(box).not.toHaveAttribute("data-unread");
  });

  it("只未读：只有蓝点", () => {
    render(<ActivityIndicator running={false} unread />);
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveAttribute("data-unread", "true");
    expect(box.querySelector("svg")).toBeNull();
    expect(box.querySelector(".bg-brand-500")).not.toBeNull();
  });

  it("运行与未读同时成立：圆环套着蓝点", () => {
    render(<ActivityIndicator running unread runningLabel="正在运行" />);
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveAttribute("data-running", "true");
    expect(box).toHaveAttribute("data-unread", "true");
    expect(box.querySelector("svg")).not.toBeNull();
    expect(box.querySelector(".bg-brand-500")).not.toBeNull();
  });

  it("圆环在方格内居中（m-auto），方格被撑高时也与蓝点同心", () => {
    render(<ActivityIndicator running unread runningLabel="正在运行" />);
    const ring = screen.getByRole("img", { name: "正在运行" });
    expect(ring).toHaveClass("absolute", "inset-0", "m-auto");
  });

  it("只需要处理：红色转圈，title / aria-label 用介入文案", () => {
    render(
      <ActivityIndicator
        running={false}
        unread={false}
        attention
        attentionLabel="等待你回答问题"
      />,
    );
    const box = screen.getByTestId("activity-indicator");
    const ring = screen.getByRole("img", { name: "等待你回答问题" });
    expect(box).toHaveAttribute("data-state", "attention");
    expect(box).toHaveAttribute("title", "等待你回答问题");
    expect(ring).toHaveClass("text-danger", "animate-spin", "absolute", "inset-0", "m-auto");
    expect(ring).toHaveAttribute("width", "14");
    expect(ring).toHaveAttribute("height", "14");
  });

  it("需要处理盖过运行中：只有一个红色圆环，没有灰色圆环，title 是介入文案", () => {
    render(
      <ActivityIndicator
        running
        unread={false}
        attention
        runningLabel="正在运行"
        attentionLabel="等待你确认工具操作"
      />,
    );
    const box = screen.getByTestId("activity-indicator");
    expect(box.querySelectorAll("svg")).toHaveLength(1);
    expect(box.querySelector("svg")).toHaveClass("text-danger");
    expect(box.querySelector(".text-fg-muted")).toBeNull();
    expect(screen.queryByRole("img", { name: "正在运行" })).toBeNull();
    expect(box).toHaveAttribute("title", "等待你确认工具操作");
    expect(box).toHaveAttribute("data-state", "attention");
  });

  it("只中断：红点，与蓝点同尺寸，title / aria-label 为中断文案", () => {
    render(
      <ActivityIndicator
        running={false}
        unread={false}
        interrupted
        interruptedLabel="对话意外中断"
      />,
    );
    const box = screen.getByTestId("activity-indicator");
    const dot = screen.getByRole("img", { name: "对话意外中断" });
    expect(box).toHaveAttribute("data-state", "interrupted");
    expect(box).toHaveAttribute("title", "对话意外中断");
    expect(box.querySelector("svg")).toBeNull();
    expect(dot).toHaveClass("bg-danger", "h-1.5", "w-1.5", "rounded-full");
  });

  it("中断盖过未读：只显示红点、不显示蓝点", () => {
    render(
      <ActivityIndicator running={false} unread interrupted interruptedLabel="对话意外中断" />,
    );
    const box = screen.getByTestId("activity-indicator");
    expect(box.querySelector(".bg-danger")).not.toBeNull();
    expect(box.querySelector(".bg-brand-500")).toBeNull();
    expect(box).toHaveAttribute("title", "对话意外中断");
  });

  it("运行中盖过中断：灰色圆环，title 为运行文案，中断红点作为圆点层仍在圆环内", () => {
    render(
      <ActivityIndicator
        running
        unread={false}
        interrupted
        runningLabel="正在运行"
        interruptedLabel="对话意外中断"
      />,
    );
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveAttribute("data-state", "running");
    expect(box).toHaveAttribute("title", "正在运行");
    expect(screen.getByRole("img", { name: "正在运行" })).toHaveClass("text-fg-muted");
    expect(screen.queryByRole("img", { name: "对话意外中断" })).toBeNull();
  });

  it("红色转圈与灰色转圈都能叠蓝点，叠法与 running+unread 一致", () => {
    const { unmount } = render(
      <ActivityIndicator running={false} unread attention attentionLabel="等待你回答问题" />,
    );
    let box = screen.getByTestId("activity-indicator");
    let ring = screen.getByRole("img", { name: "等待你回答问题" });
    let dot = box.querySelector(".bg-brand-500");
    expect(ring).toHaveClass("text-danger", "absolute", "inset-0", "m-auto");
    expect(ring.parentElement).toBe(box);
    expect(dot?.parentElement).toBe(box);
    unmount();

    render(<ActivityIndicator running unread runningLabel="正在运行" />);
    box = screen.getByTestId("activity-indicator");
    ring = screen.getByRole("img", { name: "正在运行" });
    dot = box.querySelector(".bg-brand-500");
    expect(ring).toHaveClass("text-fg-muted", "absolute", "inset-0", "m-auto");
    expect(ring.parentElement).toBe(box);
    expect(dot?.parentElement).toBe(box);
  });

  it("所有状态共用同一个 14 方格", () => {
    const cases = [
      { running: false, unread: true },
      { running: true, unread: false },
      { running: false, unread: false, attention: true },
      { running: false, unread: false, interrupted: true },
      { running: true, unread: true, attention: true, interrupted: true },
    ];
    for (const props of cases) {
      const { unmount } = render(<ActivityIndicator {...props} />);
      const box = screen.getByTestId("activity-indicator");
      expect(box.style.width).toBe("14px");
      expect(box.style.height).toBe("14px");
      expect(box).toHaveClass("items-center", "justify-center");
      unmount();
    }
  });

  it("四种状态全成立：红色转圈 + 红点（需要处理 > 运行中，中断 > 未读）", () => {
    render(
      <ActivityIndicator
        running
        unread
        attention
        interrupted
        runningLabel="正在运行"
        attentionLabel="等待你回答问题"
        interruptedLabel="对话意外中断"
      />,
    );
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveAttribute("data-state", "attention");
    expect(box.querySelectorAll("svg")).toHaveLength(1);
    expect(box.querySelector("svg")).toHaveClass("text-danger");
    expect(box.querySelector(".bg-danger")).not.toBeNull();
    expect(box.querySelector(".bg-brand-500")).toBeNull();
    expect(box).toHaveAttribute("title", "等待你回答问题");
  });

  it("运行态圆环 m-auto 居中，与蓝点同处一个居中容器", () => {
    render(<ActivityIndicator running unread runningLabel="正在运行" />);
    const box = screen.getByTestId("activity-indicator");
    const ring = screen.getByRole("img", { name: "正在运行" });
    const dot = box.querySelector(".bg-brand-500");
    expect(ring).toHaveClass("absolute", "inset-0", "m-auto");
    expect(ring.parentElement).toBe(box);
    expect(dot?.parentElement).toBe(box);
    expect(box).toHaveClass("items-center", "justify-center");
  });
});
