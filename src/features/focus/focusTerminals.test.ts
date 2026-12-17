import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import type { FocusTerminalTriggerPayload, TerminalSessionInfo } from "../../generated/commands";
import {
  DEFAULT_TERMINAL_RULES,
  MAX_TERMINAL_KEYWORDS,
  addKeyword,
  parseTerminalRules,
  parseTerminalTargets,
  terminalTarget,
  triggerSummary,
} from "./focusTerminals";
import { fenced } from "./focusTerminalTurn";

const session = (patch: Partial<TerminalSessionInfo>): TerminalSessionInfo => ({
  shell_id: "term-1",
  owner: "user",
  kind: "local",
  shell: "power_shell",
  status: "running",
  command: "",
  cwd: "D:\\ops",
  created_at_ms: 0,
  exit_code: null,
  process_id: null,
  log_path: "",
  ...patch,
});

describe("focus terminals", () => {
  it("only local PowerShell, Bash and the agent's own CMD report exit codes", () => {
    expect(terminalTarget(session({})).exitCodeSupported).toBe(true);
    expect(terminalTarget(session({ shell: "bash" })).exitCodeSupported).toBe(true);
    expect(terminalTarget(session({ shell: "cmd" })).exitCodeSupported).toBe(false);
    expect(terminalTarget(session({ shell: "cmd", owner: "agent" })).exitCodeSupported).toBe(true);
    expect(terminalTarget(session({ kind: "ssh", shell: "bash" })).exitCodeSupported).toBe(false);
  });

  it("adds trimmed keywords, skipping case-insensitive duplicates and a full list", () => {
    expect(addKeyword(["error"], "  OOM ")).toEqual(["error", "OOM"]);
    expect(addKeyword(["error"], "ERROR")).toEqual(["error"]);
    expect(addKeyword(["error"], "   ")).toEqual(["error"]);
    const full = Array.from({ length: MAX_TERMINAL_KEYWORDS }, (_, i) => `k${i}`);
    expect(addKeyword(full, "more")).toBe(full);
  });

  it("reads stored rules defensively and falls back to the defaults", () => {
    expect(parseTerminalRules(undefined)).toEqual(DEFAULT_TERMINAL_RULES);
    expect(
      parseTerminalRules({ keywords: ["a", "A", 3, " b "], exitCode: false, allowExec: "yes" }),
    ).toEqual({
      keywords: ["a", "b"],
      keywordMatch: true,
      exitCode: false,
      allowExec: false,
      ignore: [],
    });
    expect(parseTerminalRules({ ignore: ["/api/health", "/API/HEALTH", 1] }).ignore).toEqual([
      "/api/health",
    ]);
    expect(parseTerminalTargets([{ shellId: "x", label: "y" }, { shellId: 1 }, null])).toEqual([
      { shellId: "x", label: "y" },
    ]);
  });

  it("says when a PowerShell exit code is only a collapsed failure", () => {
    const t = ((key: string, opts: { code?: unknown; keyword?: unknown }) =>
      `${key}:${String(opts.code ?? opts.keyword)}`) as unknown as TFunction;
    const hit: FocusTerminalTriggerPayload = {
      watch_id: "tw1",
      shell_id: "term-1",
      reason: "exit_code",
      keyword: null,
      exit_code: 1,
      code_source: "collapsed",
      line: "",
    };
    expect(triggerSummary(hit, t)).toBe("focus.terminal.hitExitCodeCollapsed:1");
    expect(triggerSummary({ ...hit, exit_code: 3, code_source: "shell_integration" }, t)).toBe(
      "focus.terminal.hitExitCode:3",
    );
    // 老记录没有 code_source。
    const legacy = { ...hit, code_source: undefined } as unknown as FocusTerminalTriggerPayload;
    expect(triggerSummary(legacy, t)).toBe("focus.terminal.hitExitCode:1");
    expect(triggerSummary({ ...hit, reason: "keyword", keyword: "error" }, t)).toBe(
      "focus.terminal.hitKeyword:error",
    );
  });

  it("switches the fence when the output itself contains one", () => {
    expect(fenced("ok")).toBe("```text\nok\n```");
    expect(fenced("a ``` b")).toBe("~~~~text\na ``` b\n~~~~");
  });
});
