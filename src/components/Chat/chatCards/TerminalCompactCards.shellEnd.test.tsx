import { render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { TOOL_STATUS_SUCCESS } from "../constants";
import { useTerminalStore } from "../../../stores/terminalStore";
import { TerminalKillCompact, TerminalToolCard, TerminalWaitCompact } from "./TerminalToolCall";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

type Sessions = ReturnType<typeof useTerminalStore.getState>["sessions"];

const WAIT = JSON.stringify({ action: "wait", shell_id: "sh-1", until: "command_done" });
const KILL = JSON.stringify({ action: "kill", shell_id: "sh-1" });
const READ = JSON.stringify({ action: "read", shell_id: "sh-1" });

function seedSessions(status: string | null) {
  useTerminalStore.setState({
    sessions: (status ? [{ shell_id: "sh-1", status }] : []) as unknown as Sessions,
    refreshList: vi.fn().mockResolvedValue(undefined),
  });
}

function badges() {
  return Array.from(document.querySelectorAll("[data-status-tone]")).map((el) => [
    el.getAttribute("data-status-tone"),
    el.textContent,
  ]);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => seedSessions(null));

describe("wait row [shell_end]", () => {
  it.each([
    [
      "command finished",
      "status=running\n[waited: 4s]\n[command finished, exit_code: 1]\n[cursor: 10]\n[shell_end reason=command_done code=1 code_source=shell_integration]",
      ["bad", "命令退出 1"],
    ],
    [
      "pattern matched",
      "status=running\n[waited: 2s]\n[pattern matched]\n[cursor: 3]\n[shell_end reason=pattern_matched code=none code_source=unavailable pattern=READY]",
      ["ok", "已命中关键字"],
    ],
    [
      "still running",
      'status=running\n[waited: 30s]\n[command still running after 30s; call wait with until="command_done" again]\n[shell_end reason=still_running code=none code_source=unavailable wait_secs=30]',
      ["run", "仍在运行（已等 30 秒）"],
    ],
    [
      "shell exited",
      "status=exited exit_code=0\n[waited: 1s]\n[shell process exited]\n[shell_end reason=exited code=0 code_source=process]",
      ["off", "已结束"],
    ],
  ])("%s gets a badge", (_name, output, expected) => {
    render(<TerminalWaitCompact input={WAIT} output={output} status={TOOL_STATUS_SUCCESS} />);
    expect(badges()).toEqual([expected]);
  });

  it("legacy lines without [shell_end] show no badge", () => {
    render(
      <TerminalWaitCompact
        input={WAIT}
        output={"status=running\n[waited: 4s]\n[command finished, exit_code: 1]\n[cursor: 10]"}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(badges()).toEqual([]);
  });

  it("pattern tooltip names the pattern", () => {
    render(
      <TerminalWaitCompact
        input={WAIT}
        output={
          "status=running\n[shell_end reason=pattern_matched code=none code_source=unavailable pattern=BUILD OK]"
        }
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.getByText("已命中关键字").getAttribute("title")).toContain("BUILD OK");
  });

  it("collapsed PowerShell code explains itself", () => {
    render(
      <TerminalWaitCompact
        input={WAIT}
        output={"[shell_end reason=command_done code=1 code_source=collapsed]"}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.getByText("命令退出 1").getAttribute("title")).toContain("PowerShell");
  });
});

describe("kill row distinguishes killed / cancelled / interrupted", () => {
  it.each([
    ["[shell_end reason=killed code=none code_source=unavailable]", "已终止"],
    ["[shell_end reason=cancelled code=none code_source=unavailable]", "已取消"],
    ["[shell_end reason=interrupted code=none code_source=unavailable]", "已中断"],
  ])("%s", (line, label) => {
    render(
      <TerminalKillCompact
        input={KILL}
        output={`{"success":true}\n${line}`}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.getByText(label)).toHaveAttribute("data-status-tone", "off");
  });

  it("killed keeps the last command code in the tooltip", () => {
    render(
      <TerminalKillCompact
        input={KILL}
        output={"[shell_end reason=killed code=2 code_source=shell_integration]"}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.getByText("已终止").getAttribute("title")).toContain("2");
  });

  it("legacy kill output shows no badge", () => {
    render(
      <TerminalKillCompact input={KILL} output={'{"success":true}'} status={TOOL_STATUS_SUCCESS} />,
    );
    expect(badges()).toEqual([]);
  });
});

describe("session read card shows command and session status side by side", () => {
  it("command exit code next to the live session badge", () => {
    seedSessions("running");
    render(
      <TerminalToolCard
        icon={null}
        input={READ}
        output={
          "status=running\n[cursor: 3]\n[output]\nPS> \n[shell_end reason=command_done code=0 code_source=shell_integration]"
        }
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(badges()).toEqual([
      ["ok", "命令退出 0"],
      ["run", "运行中"],
    ]);
  });

  it("only the command badge once the session is gone from the registry", () => {
    render(
      <TerminalToolCard
        icon={null}
        input={READ}
        output={"[shell_end reason=command_done code=3 code_source=shell_integration]"}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(badges()).toEqual([["bad", "命令退出 3"]]);
  });
});
