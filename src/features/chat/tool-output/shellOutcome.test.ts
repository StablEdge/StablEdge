import { describe, expect, it } from "vitest";
import { findShellEnd, parseShellEndLine } from "./shellOutcome";
import { exitTooltipKey, shellEndBadge, shellEndFailed } from "./shellOutcomeBadge";

function end(line: string) {
  const parsed = parseShellEndLine(line);
  if (!parsed) throw new Error(`not a shell_end line: ${line}`);
  return parsed;
}

describe("parseShellEndLine", () => {
  it("parses all keys; pattern runs to the end of the line", () => {
    expect(
      end(
        "[shell_end reason=pattern_matched code=none code_source=unavailable wait_secs=5 suspected_failure=1 hint=no_match pattern=BUILD OK = done]",
      ),
    ).toEqual({
      reason: "pattern_matched",
      code: null,
      codeSource: "unavailable",
      waitSecs: 5,
      suspectedFailure: true,
      hint: "no_match",
      lastNativeCode: null,
      pattern: "BUILD OK = done",
    });
  });

  it("parses last_native_code", () => {
    const parsed = end(
      "[shell_end reason=exited code=0 code_source=process hint=native_masked last_native_code=-1073741515]",
    );
    expect(parsed.lastNativeCode).toBe(-1073741515);
    expect(parsed.hint).toBe("native_masked");
  });

  it("rejects other lines and lines without reason", () => {
    expect(parseShellEndLine("[exit_code: 1]")).toBeNull();
    expect(parseShellEndLine("[shell_end code=1]")).toBeNull();
    expect(parseShellEndLine("echo [shell_end reason=exited")).toBeNull();
  });

  it("findShellEnd takes the last line and is null for legacy output", () => {
    expect(findShellEnd("[stdout]\nok\n[exit_code: 0]")).toBeNull();
    expect(findShellEnd(undefined)).toBeNull();
    const out =
      "x\n[shell_end reason=exited code=0 code_source=process]\n[shell_end reason=killed code=none code_source=unavailable]";
    expect(findShellEnd(out)?.reason).toBe("killed");
  });
});

describe("shellEndBadge", () => {
  const cases: Array<[string, string | null, string | null]> = [
    ["[shell_end reason=exited code=0 code_source=process]", null, null],
    ["[shell_end reason=exited code=3 code_source=process]", null, null],
    [
      "[shell_end reason=timeout code=none code_source=unavailable wait_secs=60]",
      "bad",
      "tool.shellEnd.timeout",
    ],
    [
      "[shell_end reason=spawn_failed code=none code_source=unavailable]",
      "bad",
      "tool.shellEnd.spawnFailed",
    ],
    ["[shell_end reason=killed code=none code_source=unavailable]", "off", "tool.shellEnd.killed"],
    [
      "[shell_end reason=cancelled code=none code_source=unavailable]",
      "off",
      "tool.shellEnd.cancelled",
    ],
    [
      "[shell_end reason=interrupted code=none code_source=unavailable]",
      "off",
      "tool.status.interrupted",
    ],
    [
      "[shell_end reason=command_done code=0 code_source=shell_integration]",
      "ok",
      "tool.shellEnd.commandExit",
    ],
    [
      "[shell_end reason=command_done code=2 code_source=shell_integration]",
      "bad",
      "tool.shellEnd.commandExit",
    ],
    [
      "[shell_end reason=pattern_matched code=none code_source=unavailable pattern=READY]",
      "ok",
      "tool.shellEnd.patternMatched",
    ],
    [
      "[shell_end reason=still_running code=none code_source=unavailable wait_secs=30]",
      "run",
      "tool.shellEnd.stillRunningWaited",
    ],
    [
      "[shell_end reason=exited code=0 code_source=process suspected_failure=1]",
      "wait",
      "tool.shellEnd.suspected",
    ],
    [
      "[shell_end reason=exited code=1 code_source=process hint=no_match]",
      "off",
      "tool.shellEnd.noMatch",
    ],
    [
      "[shell_end reason=exited code=1 code_source=process hint=has_diff]",
      "off",
      "tool.shellEnd.hasDiff",
    ],
    [
      "[shell_end reason=exited code=0 code_source=process suspected_failure=1 hint=bare_exit last_native_code=3]",
      "wait",
      "tool.shellEnd.suspected",
    ],
    [
      "[shell_end reason=exited code=0 code_source=process hint=native_masked last_native_code=3]",
      "off",
      "tool.shellEnd.nativeMasked",
    ],
    // 没有原生码的 native_masked（不该出现）不出徽标，沿用旧逻辑。
    ["[shell_end reason=exited code=0 code_source=process hint=native_masked]", null, null],
    ["[shell_end reason=future_reason code=none code_source=unavailable]", null, null],
  ];

  it.each(cases)("%s", (line, tone, labelKey) => {
    const badge = shellEndBadge(end(line));
    expect(badge?.tone ?? null).toBe(tone);
    expect(badge?.labelKey ?? null).toBe(labelKey);
  });

  it("killed keeps the last command code in the tooltip params", () => {
    const badge = shellEndBadge(
      end("[shell_end reason=killed code=1 code_source=shell_integration]"),
    );
    expect(badge?.titleKey).toBe("tool.shellEnd.killedTooltip");
    expect(badge?.params).toEqual({ code: 1 });
  });

  it("bare exit / native masked tooltips carry the native code", () => {
    const bare = shellEndBadge(
      end(
        "[shell_end reason=exited code=0 code_source=process suspected_failure=1 hint=bare_exit last_native_code=3]",
      ),
    );
    expect(bare?.titleKey).toBe("tool.shellEnd.bareExitTooltip");
    expect(bare?.params).toEqual({ code: 3 });
    const masked = shellEndBadge(
      end(
        "[shell_end reason=exited code=0 code_source=process hint=native_masked last_native_code=3]",
      ),
    );
    expect(masked?.titleKey).toBe("tool.shellEnd.nativeMaskedTooltip");
    expect(masked?.params).toEqual({ code: 3 });
    expect(
      shellEndFailed(
        end(
          "[shell_end reason=exited code=0 code_source=process hint=native_masked last_native_code=3]",
        ),
      ),
    ).toBe(false);
  });

  it("cd_failed keeps the red exit badge and explains that the rest of the line did not run", () => {
    const oneshot = end("[shell_end reason=exited code=1 code_source=process hint=cd_failed]");
    expect(shellEndBadge(oneshot)).toBeNull();
    expect(exitTooltipKey(oneshot)).toBe("tool.shellEnd.cdFailedTooltip");
    const session = shellEndBadge(
      end("[shell_end reason=command_done code=1 code_source=shell_integration hint=cd_failed]"),
    );
    expect(session?.tone).toBe("bad");
    expect(session?.titleKey).toBe("tool.shellEnd.cdFailedTooltip");
    const collapsed = shellEndBadge(
      end("[shell_end reason=command_done code=1 code_source=collapsed]"),
    );
    expect(collapsed?.titleKey).toBe("tool.shellEnd.collapsedTooltip");
  });

  it("session execute cards leave still_running to the session badge", () => {
    expect(
      shellEndBadge(
        end("[shell_end reason=still_running code=none code_source=unavailable]"),
        true,
      ),
    ).toBeNull();
  });

  it("timeout and spawn failures count as failed; collapsed / cmd chain get their own tooltip", () => {
    expect(
      shellEndFailed(end("[shell_end reason=timeout code=none code_source=unavailable]")),
    ).toBe(true);
    expect(shellEndFailed(end("[shell_end reason=exited code=1 code_source=process]"))).toBe(false);
    expect(shellEndFailed(null)).toBe(false);
    expect(exitTooltipKey(end("[shell_end reason=exited code=1 code_source=collapsed]"))).toBe(
      "tool.shellEnd.collapsedTooltip",
    );
    expect(
      exitTooltipKey(end("[shell_end reason=exited code=1 code_source=process hint=cmd_chain]")),
    ).toBe("tool.shellEnd.cmdChainTooltip");
    expect(exitTooltipKey(null)).toBeNull();
  });
});
