import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useBrowserAgentActingStore } from "../../stores/browserAgentActingStore";
import type { BrowserAgentActing } from "../../stores/browserAgentActingStore";
import type { BrowserEditorTab } from "../../stores/editorStore";
import {
  BrowserAgentActingBar,
  BrowserAgentActingSlot,
  BrowserAgentTabDot,
} from "./BrowserAgentActingBar";

const TAB = "tab-1";

function setActing(tabId: string, patch: Partial<BrowserAgentActing>) {
  useBrowserAgentActingStore.setState((s) => ({
    byTab: {
      ...s.byTab,
      [tabId]: { threadId: "thread-1", step: null, active: true, endedReason: null, ...patch },
    },
  }));
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useBrowserAgentActingStore.setState({ byTab: {} });
});

describe("BrowserAgentActingBar", () => {
  it("没有状态时什么都不渲染", () => {
    const { container } = render(<BrowserAgentActingBar tabId={TAB} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("active + step：显示正在操作、步骤文案、接手提示和停止按钮", () => {
    setActing(TAB, { step: "click" });
    render(<BrowserAgentActingBar tabId={TAB} />);
    expect(screen.getByText("Agent 正在操作此页面 · 正在点击")).toBeInTheDocument();
    expect(screen.getByText("在页面里点击或按键即可接手")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止" })).toBeEnabled();
  });

  it("点击停止调用 stop(tabId)，返回前按钮禁用", async () => {
    let resolve: (v: boolean) => void = () => {};
    const stop = vi.fn(() => new Promise<boolean>((r) => (resolve = r)));
    useBrowserAgentActingStore.setState({ stop });
    setActing(TAB, { step: "type" });
    const user = userEvent.setup();
    render(<BrowserAgentActingBar tabId={TAB} />);
    const button = screen.getByRole("button", { name: "停止" });
    await user.click(button);
    expect(stop).toHaveBeenCalledWith(TAB);
    expect(button).toBeDisabled();
    await act(async () => resolve(true));
    expect(button).toBeEnabled();
  });

  it.each([
    ["done", "Agent 已完成操作", "text-fg-muted"],
    ["stopped", "已停止 Agent 操作", "text-fg-muted"],
    ["error", "Agent 操作中断", "text-danger"],
  ] as const)("ended=%s 显示对应文案", (reason, text, tone) => {
    setActing(TAB, { active: false, endedReason: reason });
    render(<BrowserAgentActingBar tabId={TAB} />);
    expect(screen.getByText(text)).toHaveClass(tone);
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
  });

  it("ended=took_over 不显示结束提示（等同收起）", () => {
    setActing(TAB, { active: false, endedReason: "took_over" });
    const { container } = render(<BrowserAgentActingBar tabId={TAB} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("点击关闭调用 dismiss(tabId)", async () => {
    const dismiss = vi.fn();
    useBrowserAgentActingStore.setState({ dismiss });
    setActing(TAB, { active: false, endedReason: "done" });
    const user = userEvent.setup();
    render(<BrowserAgentActingBar tabId={TAB} />);
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(dismiss).toHaveBeenCalledWith(TAB);
  });

  it("不抢焦点：出现时不改变 activeElement", () => {
    setActing(TAB, { step: "click" });
    const before = document.activeElement;
    render(<BrowserAgentActingBar tabId={TAB} />);
    expect(document.activeElement).toBe(before);
  });
});

describe("BrowserAgentActingSlot", () => {
  const tab = (id: string) => ({ id: `browser:${id}` }) as BrowserEditorTab;

  it("指示条在占位区上方的正常流里，不盖在占位区上", () => {
    setActing(TAB, { step: "navigate" });
    render(
      <BrowserAgentActingSlot tab={tab(TAB)}>
        <div data-testid="surface" />
      </BrowserAgentActingSlot>,
    );
    const bar = screen.getByTestId("browser-agent-acting-bar");
    const slot = screen.getByTestId("browser-agent-surface-slot");
    expect(bar.parentElement).toBe(slot.parentElement);
    expect(bar.nextElementSibling).toBe(slot);
    expect(bar.className).not.toMatch(/\b(absolute|fixed)\b/);
    expect(bar).toHaveClass("shrink-0");
    expect(slot).toHaveClass("flex-1", "min-h-0");
    expect(slot).toContainElement(screen.getByTestId("surface"));
  });

  it("切换标签不算接手：切走再切回，各标签状态保持不变", () => {
    setActing(TAB, { step: "click" });
    const { rerender } = render(
      <BrowserAgentActingSlot tab={tab(TAB)}>
        <div />
      </BrowserAgentActingSlot>,
    );
    expect(screen.getByText(/正在点击/)).toBeInTheDocument();
    rerender(
      <BrowserAgentActingSlot tab={tab("tab-2")}>
        <div />
      </BrowserAgentActingSlot>,
    );
    expect(screen.queryByTestId("browser-agent-acting-bar")).toBeNull();
    rerender(
      <BrowserAgentActingSlot tab={tab(TAB)}>
        <div />
      </BrowserAgentActingSlot>,
    );
    expect(screen.getByText(/正在点击/)).toBeInTheDocument();
    expect(useBrowserAgentActingStore.getState().byTab[TAB]).toMatchObject({
      active: true,
      step: "click",
      endedReason: null,
    });
  });
});

it("标签头小点只在 active 时显示", () => {
  render(<BrowserAgentTabDot tabId={TAB} />);
  expect(screen.queryByTestId("browser-agent-tab-dot")).toBeNull();
  act(() => setActing(TAB, {}));
  expect(screen.getByTestId("browser-agent-tab-dot")).toBeInTheDocument();
});
