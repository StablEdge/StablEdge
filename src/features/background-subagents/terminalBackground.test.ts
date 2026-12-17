import { describe, expect, it } from "vitest";
import { isTerminalBackgroundStart } from "./terminalBackground";

describe("isTerminalBackgroundStart", () => {
  const started = JSON.stringify({
    ok: true,
    status: "running",
    background: true,
    worker_id: "c1",
  });

  it("detects a terminal background wait that just started", () => {
    expect(isTerminalBackgroundStart("terminal", started)).toBe(true);
  });

  it("ignores other tools, errors and plain wait output", () => {
    expect(isTerminalBackgroundStart("subagent_tool", started)).toBe(false);
    expect(
      isTerminalBackgroundStart(
        "terminal",
        JSON.stringify({ error: { code: "stop_condition_required", background: true } }),
      ),
    ).toBe(false);
    expect(isTerminalBackgroundStart("terminal", "status=running\n[command finished]")).toBe(false);
    expect(isTerminalBackgroundStart("terminal", undefined)).toBe(false);
  });
});
