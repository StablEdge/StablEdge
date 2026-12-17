import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { TOOL_STATUS_SUCCESS } from "../constants";
import { TerminalToolCard } from "./TerminalToolCall";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

const EXECUTE = JSON.stringify({ action: "execute", command: "npm test" });

function renderCard(output: string, input = EXECUTE) {
  return render(
    <TerminalToolCard icon={null} input={input} output={output} status={TOOL_STATUS_SUCCESS} />,
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("TerminalToolCard [shell_end]", () => {
  it("does not render the shell_end line in the output", () => {
    renderCard(
      "[stdout]\nok\n[exit_code: 0]\n[shell_end reason=exited code=0 code_source=process]",
    );
    expect(screen.getByTestId("terminal-output-box").textContent).toBe("ok");
  });

  it("timeout shows a timeout badge instead of a plain failure", () => {
    renderCard(
      "[error] [副作用：未知] 504 Gateway Timeout\n[shell_end reason=timeout code=none code_source=unavailable wait_secs=60]",
    );
    expect(screen.getByText("超时 60 秒")).toHaveAttribute("data-status-tone", "bad");
  });

  it("suspected failure overrides the success icon", () => {
    renderCard(
      "[stdout]\n编译失败\n[exit_code: 0]\n[shell_end reason=exited code=0 code_source=process suspected_failure=1]",
    );
    expect(screen.getByText("疑似失败")).toHaveAttribute("data-status-tone", "wait");
  });

  it("non-zero exit still shows the exit code badge; collapsed code gets the PowerShell tooltip", () => {
    renderCard(
      "[stdout]\nx\n[exit_code: 1]\n[shell_end reason=exited code=1 code_source=collapsed]",
    );
    const tag = screen.getByText("退出码 1").closest("[data-status-tone]");
    expect(tag?.getAttribute("title")).toContain("PowerShell");
  });

  it("read card shows the finished command exit code of a running session", () => {
    renderCard(
      "status=running\n[cursor: 3]\n[output]\nPS> \n[shell_end reason=command_done code=2 code_source=shell_integration]",
      JSON.stringify({ action: "read", shell_id: "sh-1" }),
    );
    expect(screen.getByText("命令退出 2")).toHaveAttribute("data-status-tone", "bad");
  });
});
