import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./FileToolCallCard", () => ({
  FileToolCallCard: () => <div data-testid="file-tool-call-card" />,
}));
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: vi.fn().mockResolvedValue({ thumbnail_data_url: "data:image/png;base64,AA==" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${Object.values(options).join(",")}` : key,
  }),
}));

import { ToolCallBlock } from "./ToolCallBlock";
import { parseTerminalOutput, tokenizeShellCommand } from "./terminalOutput";

describe("terminal tool rendering", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses shell_tool markers into sections and exit code", () => {
    const parsed = parseTerminalOutput(
      "[stdout]\n(3366, 3116)\n[stderr]\nwarn: x\n[exit_code: 2]\n[output was truncated]",
    );
    expect(parsed.sections).toEqual([
      { kind: "stdout", text: "(3366, 3116)" },
      { kind: "stderr", text: "warn: x" },
    ]);
    expect(parsed.exitCode).toBe(2);
    expect(parsed.truncated).toBe(true);
    expect(parseTerminalOutput("[no output, exit_code: 0]")).toMatchObject({
      sections: [],
      exitCode: 0,
    });
    expect(
      parseTerminalOutput("[persistent terminal created] shell_id=sh-1 status=running").shellId,
    ).toBe("sh-1");
  });

  it("highlights command names after pipes, strings, flags and variables", () => {
    const tokens = tokenizeShellCommand(
      "cd D:\\repo; rg -ln 'a|b' src | Select-Object -First 10 $env:HOME",
    ).filter((token) => token.text.trim());
    const kinds = Object.fromEntries(tokens.map((token) => [token.text, token.kind]));
    expect(kinds).toMatchObject({
      cd: "cmd",
      ";": "operator",
      rg: "cmd",
      "-ln": "flag",
      "'a|b'": "string",
      "|": "operator",
      "Select-Object": "cmd",
      "-First": "flag",
      "10": "number",
      "$env:HOME": "variable",
    });
    expect(tokens.map((token) => token.text).join("")).toBe(
      "cdD:\\repo;rg-ln'a|b'src|Select-Object-First10$env:HOME",
    );
  });

  it("execute shows a clean output and a non-zero exit badge, tail preview on failure", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "t1",
            toolName: "terminal",
            input: '{"action":"execute","action_name":"裁剪校验","command":"python crop.py"}',
            output: "[stdout]\nsize ok\n[stderr]\nTraceback\n[exit_code: 1]",
          },
        ]}
      />,
    );
    expect(screen.getByText("裁剪校验")).toBeInTheDocument();
    expect(screen.getByText("tool.terminalExit:1")).toBeInTheDocument();
    // 失败不自动展开：命令留在头部，输出以尾部预览常驻。
    expect(screen.getByTestId("terminal-header-command")).toHaveTextContent("python crop.py");
    expect(screen.getByTestId("terminal-output-box")).toHaveAttribute("data-state", "tail");
    expect(screen.getByText("size ok")).toBeInTheDocument();
    expect(screen.getByText("Traceback")).toHaveClass("text-danger");
    expect(screen.queryByText(/\[stdout\]|\[exit_code/)).not.toBeInTheDocument();
  });

  it("wait counts up while running and shows the real duration once done", () => {
    vi.useFakeTimers();
    const call = { toolCallId: "w", toolName: "terminal", input: '{"action":"wait","timeout":45}' };
    const first = render(<ToolCallBlock calls={[call]} />);
    expect(screen.getByTestId("compact-tool-call-card")).toBeInTheDocument();
    expect(screen.getByText("tool.waitElapsed:message.durationSeconds:0")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText("tool.waitElapsed:message.durationSeconds:3")).toBeInTheDocument();
    // 重挂（滚出视窗再回来）不把已等时长清零。
    first.unmount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    const { rerender } = render(<ToolCallBlock calls={[call]} />);
    expect(screen.getByText("tool.waitElapsed:message.durationSeconds:5")).toBeInTheDocument();
    rerender(
      <ToolCallBlock calls={[{ ...call, output: "status=running\n[waited: 75s]\n[cursor: 9]" }]} />,
    );
    expect(
      screen.getByText("tool.waitTook:message.durationMinutesSeconds:1,15"),
    ).toBeInTheDocument();
    rerender(<ToolCallBlock calls={[{ ...call, output: "done" }]} />);
    expect(screen.getByText("tool.waitFor:45")).toBeInTheDocument();
  });

  it("wait until the command ends says so while counting up", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "w2",
            toolName: "terminal",
            input: '{"action":"wait","timeout":600,"until":"command_done"}',
          },
        ]}
      />,
    );
    expect(
      screen.getByText("tool.waitCommandDoneElapsed:message.durationSeconds:0"),
    ).toBeInTheDocument();
  });

  it("kill is a compact row", () => {
    render(
      <ToolCallBlock
        calls={[
          { toolCallId: "k", toolName: "terminal", input: '{"action":"kill","shell_id":"sh-9"}' },
        ]}
      />,
    );
    expect(screen.getByTestId("compact-tool-call-card")).toHaveTextContent(
      "toolName.terminal.kill",
    );
    expect(screen.getByText("sh-9")).toBeInTheDocument();
  });
});

describe("browser trail", () => {
  it("chains consecutive browser calls into one step line with the current host", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "b1",
            toolName: "browser",
            input: '{"action":"navigate","url":"https://example.com/login"}',
            output: "ok",
          },
          {
            toolCallId: "b2",
            toolName: "browser",
            input: '{"action":"click","selector":"#submit","action_name":"提交表单"}',
            output: "Error: element not found",
          },
          { toolCallId: "b3", toolName: "browser", input: '{"action":"type","selector":"#q"' },
        ]}
      />,
    );
    expect(screen.getAllByTestId("browser-trail")).toHaveLength(1);
    expect(screen.getAllByTestId("browser-trail-step")).toHaveLength(3);
    expect(screen.getByText("example.com")).toBeInTheDocument();
    expect(screen.getByText("提交表单")).toBeInTheDocument();
    expect(screen.getByText("#submit")).toBeInTheDocument();
    expect(screen.getByText(/element not found/)).toBeInTheDocument();
    expect(screen.queryByText("ok")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("toolName.browser.navigate"));
    expect(screen.getByText("ok")).toBeInTheDocument();
  });
});

describe("creative image", () => {
  it("reserves square placeholders by count while generating several images", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c",
            toolName: "creative_image",
            input: '{"prompt":"一只橘猫","count":2,"aspect_ratio":"16:9"}',
          },
        ]}
      />,
    );
    const placeholders = screen.getByTestId("creative-image-placeholders");
    expect(placeholders.children).toHaveLength(2);
    expect(placeholders.children[0]).toHaveClass("aspect-square");
    expect(screen.getByText("一只橘猫")).toBeInTheDocument();
    expect(screen.getByText("toolName.creative_image")).toBeInTheDocument();
  });
});
