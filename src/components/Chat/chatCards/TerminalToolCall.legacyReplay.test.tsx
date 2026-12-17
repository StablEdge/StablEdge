/**
 * 老会话回放锁：历史工具结果里没有 `[shell_end …]` 行时，终端卡与 wait / kill 紧凑行的渲染
 * 必须与引入 ShellOutcome 之前逐字节一致。快照在改动之前生成，之后不允许更新。
 */
import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { TOOL_STATUS_FAILED, TOOL_STATUS_SUCCESS } from "../constants";
import { TerminalKillCompact, TerminalToolCard, TerminalWaitCompact } from "./TerminalToolCall";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

const EXECUTE = JSON.stringify({ action: "execute", command: "npm test" });
const PERSISTENT = JSON.stringify({
  action: "execute",
  command: "npm run dev",
  mode: "persistent",
});
const WAIT = JSON.stringify({ action: "wait", shell_id: "sh-old", until: "command_done" });
const KILL = JSON.stringify({ action: "kill", shell_id: "sh-old" });

const EXECUTE_CASES: Array<[string, string, string]> = [
  ["success", EXECUTE, "[stdout]\nok\n[exit_code: 0]"],
  ["exit-1", EXECUTE, "[stderr]\nboom\n[exit_code: 1]"],
  ["no-output", EXECUTE, "[no output, exit_code: 0]"],
  ["truncated", EXECUTE, "[stdout]\nx\n[exit_code: 0]\n[output was truncated]"],
  ["timeout-error", EXECUTE, "[error] [副作用：未知] 504 Gateway Timeout"],
  [
    "persistent",
    PERSISTENT,
    "[persistent terminal created] shell_id=sh-old status=running\n用 terminal 的 wait/read action 观察输出，write 发送输入，kill 结束。",
  ],
  [
    "read",
    JSON.stringify({ action: "read", shell_id: "sh-old" }),
    "status=running\n[cursor: 9]\n[output]\nPS> ",
  ],
];

const WAIT_CASES: Array<[string, string]> = [
  ["finished", "status=running\n[waited: 4s]\n[command finished, exit_code: 1]\n[cursor: 10]"],
  ["matched", "status=running\n[waited: 2s]\n[pattern matched]\n[cursor: 3]"],
  [
    "pending",
    'status=running\n[waited: 30s]\n[command still running after 30s; call wait with until="command_done" again]',
  ],
];

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("legacy terminal replay (no [shell_end])", () => {
  it.each(EXECUTE_CASES)("execute card %s renders unchanged", (name, input, output) => {
    const status = output.startsWith("[error]") ? TOOL_STATUS_FAILED : TOOL_STATUS_SUCCESS;
    const { container } = render(
      <TerminalToolCard icon={null} input={input} output={output} status={status} />,
    );
    expect(container.innerHTML).toMatchSnapshot(name);
  });

  it.each(WAIT_CASES)("wait row %s renders unchanged", (name, output) => {
    const { container } = render(
      <TerminalWaitCompact input={WAIT} output={output} status={TOOL_STATUS_SUCCESS} />,
    );
    expect(container.innerHTML).toMatchSnapshot(name);
  });

  it("kill row renders unchanged", () => {
    const { container } = render(<TerminalKillCompact input={KILL} status={TOOL_STATUS_SUCCESS} />);
    expect(container.innerHTML).toMatchSnapshot("kill");
  });
});
