import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { TerminalToolCard } from "./TerminalToolCall";
import { TAIL_CLAMP_COLLAPSED_CLASS } from "../../../shared/ui/tailClampConstants";
import {
  CHAT_TERMINAL_LIVE_TAIL_HEIGHT_CLASS,
  CHAT_TERMINAL_OUTPUT_FULL_CLASS,
} from "../../../features/chat/surface/chatTerminalStyles";

const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "terminal_live_output_read") {
      return {
        found: true,
        segments: [
          { stream: "stdout", text: "building…\n" },
          { stream: "stderr", text: "warn: slow\n" },
        ],
        cursor: 2,
        done: true,
        dropped_before: false,
      };
    }
    if (cmd === "terminal_list") return [{ shell_id: "sh-1", status: "running" }];
    return null;
  }),
);
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("./LiveTerminalView", () => ({
  LiveTerminalView: ({
    shellId,
    heightClassName,
    fitContent,
    tailPreview,
  }: {
    shellId: string;
    heightClassName?: string;
    fitContent?: boolean;
    tailPreview?: boolean;
  }) => (
    <div
      data-testid="terminal-live-view"
      data-height={heightClassName}
      data-fit={String(Boolean(fitContent))}
      data-tail={String(Boolean(tailPreview))}
    >
      {shellId}
    </div>
  ),
}));

const EXECUTE_INPUT = JSON.stringify({ action: "execute", command: "npm run build" });

function header(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>("[aria-expanded]");
  if (!element) throw new Error("terminal header not found");
  return element;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("TerminalToolCard 活终端", () => {
  it("oneshot 执行中按工具调用 id 显示实时输出", async () => {
    render(
      <TerminalToolCard
        icon={null}
        input={JSON.stringify({ action: "execute", command: "npm run build" })}
        status="running"
        toolCallId="call-9"
      />,
    );

    expect(await screen.findByText("building…")).toBeInTheDocument();
    expect(screen.getByText("warn: slow")).toHaveClass("text-danger");
    expect(invokeCmd).toHaveBeenCalledWith("terminal_live_output_read", {
      liveId: "call-9",
      fromCursor: 0,
      waitMs: 1000,
    });
  });

  it("常驻会话仍在运行时内嵌实时终端，预览贴底 / 展开到真实高度，并可结束进程", async () => {
    const { container } = render(
      <TerminalToolCard
        icon={null}
        input={JSON.stringify({ action: "execute", mode: "persistent", command: "npm run dev" })}
        output="[persistent terminal created] shell_id=sh-1 status=running"
        status="success"
        toolCallId="call-10"
      />,
    );

    const live = await screen.findByTestId("terminal-live-view");
    expect(live).toHaveTextContent("sh-1");
    // 会话运行中也只给尾部预览高度，不自动展开。
    expect(live).toHaveAttribute("data-height", CHAT_TERMINAL_LIVE_TAIL_HEIGHT_CLASS);
    expect(live).toHaveAttribute("data-fit", "false");
    expect(live).toHaveAttribute("data-tail", "true");
    fireEvent.click(header(container));
    const expanded = screen.getByTestId("terminal-live-view");
    expect(expanded).toHaveAttribute("data-fit", "true");
    expect(expanded).toHaveAttribute("data-tail", "false");
    fireEvent.click(screen.getByTestId("terminal-kill-session"));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("terminal_kill", { shellId: "sh-1" }),
    );
  });
});

describe("TerminalToolCard 尾部预览", () => {
  it("执行中只显示尾部预览，不展开全部", async () => {
    const { container } = render(
      <TerminalToolCard icon={null} input={EXECUTE_INPUT} status="running" toolCallId="call-1" />,
    );
    await screen.findByText("building…");
    const box = screen.getByTestId("terminal-output-box");
    expect(box).toHaveAttribute("data-state", "tail");
    expect(box.className).toContain(TAIL_CLAMP_COLLAPSED_CLASS);
    expect(header(container)).toHaveAttribute("aria-expanded", "false");
    // 预览时命令只在头部出现一次，不占预览行数。
    expect(screen.queryByTestId("terminal-command")).not.toBeInTheDocument();
    expect(screen.getByTestId("terminal-header-command")).toHaveTextContent("npm run build");
    expect(screen.getByTestId("terminal-header-command")).not.toHaveClass("invisible");
  });

  it("跑完不收起：输出仍在同一个预览容器里", async () => {
    const { rerender } = render(
      <TerminalToolCard icon={null} input={EXECUTE_INPUT} status="running" toolCallId="call-2" />,
    );
    await screen.findByText("building…");
    const box = screen.getByTestId("terminal-output-box");
    rerender(
      <TerminalToolCard
        icon={null}
        input={EXECUTE_INPUT}
        output={"[stdout]\ndone\n[exit_code: 0]"}
        status="success"
        toolCallId="call-2"
      />,
    );
    expect(screen.getByTestId("terminal-body")).toBeInTheDocument();
    expect(screen.getByTestId("terminal-output-box")).toBe(box);
    expect(box).toHaveAttribute("data-state", "tail");
    expect(screen.getByText("done")).toBeInTheDocument();
  });

  it("失败不自动展开，头部照常标红", () => {
    const { container } = render(
      <TerminalToolCard
        icon={null}
        input={EXECUTE_INPUT}
        output={"[stderr]\nerror: boom\n[exit_code: 1]"}
        status="success"
      />,
    );
    expect(screen.getByTestId("terminal-output-box")).toHaveAttribute("data-state", "tail");
    expect(header(container)).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("error: boom")).toHaveClass("text-danger");
    expect(screen.getByText("退出码 1")).toBeInTheDocument();
  });

  it("点击头部展开全部，再点恢复预览", () => {
    const { container } = render(
      <TerminalToolCard
        icon={null}
        input={EXECUTE_INPUT}
        output={"[stdout]\nline\n[exit_code: 0]"}
        status="success"
      />,
    );
    fireEvent.click(header(container));
    const box = screen.getByTestId("terminal-output-box");
    expect(box).toHaveAttribute("data-state", "full");
    expect(box.className).toContain(CHAT_TERMINAL_OUTPUT_FULL_CLASS);
    // 展开到真实高度：不再限高，也没有纵向内部滚动。
    expect(box.className).not.toMatch(/max-h-/);
    expect(box).not.toHaveClass("overflow-auto");
    expect(box.className).not.toContain(TAIL_CLAMP_COLLAPSED_CLASS);
    expect(header(container)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("terminal-command")).toHaveTextContent("npm run build");
    expect(screen.getByTestId("terminal-header-command")).toHaveClass("invisible");

    fireEvent.keyDown(header(container), { key: "Enter" });
    expect(screen.getByTestId("terminal-output-box")).toHaveAttribute("data-state", "tail");
    expect(screen.queryByTestId("terminal-command")).not.toBeInTheDocument();
  });

  it("老记录空输出且未运行时不渲染正文", () => {
    render(<TerminalToolCard icon={null} input={EXECUTE_INPUT} output="" status="success" />);
    expect(screen.queryByTestId("terminal-body")).not.toBeInTheDocument();
  });
});
