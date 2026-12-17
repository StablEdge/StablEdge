import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

import { DRAFT_FOCUS_KEY, useFocusStore } from "./focusStore";
import { DEFAULT_TERMINAL_RULES, type FocusTerminalTarget } from "./focusTerminals";
import { grantedThreadOf, useFocusTerminalStore } from "./focusTerminalStore";

const ssh: FocusTerminalTarget = {
  shellId: "term-ssh",
  label: "bash ~",
  kind: "ssh",
  owner: "user",
  exitCodeSupported: false,
};
const agentPs: FocusTerminalTarget = {
  shellId: "term-agent",
  label: "PowerShell proj",
  kind: "local",
  owner: "agent",
  exitCodeSupported: true,
};
const execRules = { ...DEFAULT_TERMINAL_RULES, allowExec: true };

function route(fail: Partial<Record<string, string>> = {}) {
  let next = 1;
  invokeCmd.mockImplementation((cmd: string) => {
    if (fail[cmd]) return Promise.reject(new Error(fail[cmd]));
    switch (cmd) {
      case CMD.FOCUS_TERMINAL_WATCH_START:
        return Promise.resolve(`tw${next++}`);
      case CMD.FOCUS_WATCH_STOP:
        return Promise.resolve(true);
      case CMD.FOCUS_TERMINAL_EXCERPT:
        return Promise.resolve("$ ls");
      case CMD.FOCUS_TERMINAL_GRANT:
      case CMD.FOCUS_TERMINAL_REVOKE:
        return Promise.resolve(null);
      case CMD.FOCUS_TERMINAL_REVOKE_SHELL:
        return Promise.resolve(true);
      default:
        return Promise.reject(new Error(`unexpected ${cmd}`));
    }
  });
}

const calls = (cmd: string) => invokeCmd.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a);

beforeEach(() => {
  invokeCmd.mockReset();
  route();
  useFocusTerminalStore.setState({ byThread: {}, previews: {} });
  useFocusStore.setState({ configByThread: {}, sessionByThread: {}, errorByThread: {} });
});

describe("focus terminal store", () => {
  it("watches each terminal, only asks for exit codes where the shell reports them, and grants user terminals", async () => {
    await useFocusTerminalStore.getState().startFor("t1", [ssh, agentPs], execRules);

    expect(calls(CMD.FOCUS_TERMINAL_WATCH_START)).toEqual([
      {
        shellId: "term-ssh",
        rules: { keywords: DEFAULT_TERMINAL_RULES.keywords, ignore: [], exit_code: false },
      },
      {
        shellId: "term-agent",
        rules: { keywords: DEFAULT_TERMINAL_RULES.keywords, ignore: [], exit_code: true },
      },
    ]);
    expect(calls(CMD.FOCUS_TERMINAL_GRANT)).toEqual([{ threadId: "t1", shellIds: ["term-ssh"] }]);
    expect(useFocusTerminalStore.getState().turnTerminals("t1")).toEqual([
      { shell_id: "term-ssh", label: "bash ~ · SSH", writable: true },
      { shell_id: "term-agent", label: "PowerShell proj", writable: true },
    ]);
  });

  it("sends no keywords when keyword matching is off and grants nothing without allow-exec", async () => {
    await useFocusTerminalStore
      .getState()
      .startFor("t1", [ssh], { ...DEFAULT_TERMINAL_RULES, keywordMatch: false });

    expect(calls(CMD.FOCUS_TERMINAL_WATCH_START)[0]).toMatchObject({
      rules: { keywords: [] },
    });
    expect(calls(CMD.FOCUS_TERMINAL_GRANT)).toEqual([]);
    expect(useFocusTerminalStore.getState().turnTerminals("t1")[0].writable).toBe(false);
  });

  it("closes the watches it opened when a grant fails and passes the error on", async () => {
    route({ [CMD.FOCUS_TERMINAL_GRANT]: "gone" });

    await expect(useFocusTerminalStore.getState().startFor("t1", [ssh], execRules)).rejects.toThrow(
      "gone",
    );
    expect(calls(CMD.FOCUS_WATCH_STOP)).toEqual([{ watchId: "tw1" }]);
    expect(useFocusTerminalStore.getState().byThread.t1).toBeUndefined();
  });

  it("claims triggers and stops by watch id, and ignores others", async () => {
    await useFocusTerminalStore.getState().startFor("t1", [ssh], execRules);
    const store = useFocusTerminalStore.getState();
    const trigger = {
      watch_id: "tw1",
      shell_id: "term-ssh",
      reason: "keyword" as const,
      keyword: "error",
      exit_code: null,
      code_source: null,
      line: "ERROR boom",
    };

    expect(store.handleTrigger({ ...trigger, watch_id: "other" })).toBeNull();
    expect(store.handleTrigger(trigger)).toBe("t1");
    expect(useFocusTerminalStore.getState().byThread.t1.watches[0].lastTrigger).toEqual(trigger);

    expect(store.handleStopped({ watch_id: "tw1", reason: "target_gone", message: "" })).toBe(true);
    expect(useFocusTerminalStore.getState().turnTerminals("t1")).toEqual([]);
    expect(grantedThreadOf(useFocusTerminalStore.getState().byThread, "term-ssh")).toBeNull();
  });

  it("revoking one terminal keeps watching it but marks it read-only", async () => {
    await useFocusTerminalStore.getState().startFor("t1", [ssh], execRules);
    expect(grantedThreadOf(useFocusTerminalStore.getState().byThread, "term-ssh")).toBe("t1");

    await useFocusTerminalStore.getState().revokeShell("term-ssh");

    expect(calls(CMD.FOCUS_TERMINAL_REVOKE_SHELL)).toEqual([{ shellId: "term-ssh" }]);
    expect(grantedThreadOf(useFocusTerminalStore.getState().byThread, "term-ssh")).toBeNull();
    expect(useFocusTerminalStore.getState().turnTerminals("t1")[0].writable).toBe(false);
  });
});

describe("focus store with terminals", () => {
  it("starts with only terminals picked, then stopping closes watches and revokes the grant", async () => {
    useFocusStore.getState().setTerminals("t1", [ssh]);
    useFocusStore.getState().setTerminalRules("t1", execRules);

    await useFocusStore.getState().start("t1", false);
    expect(useFocusStore.getState().sessionByThread.t1).toBeTruthy();
    expect(calls(CMD.FOCUS_TERMINAL_GRANT)).toEqual([{ threadId: "t1", shellIds: ["term-ssh"] }]);

    await useFocusStore.getState().stop("t1");
    expect(calls(CMD.FOCUS_WATCH_STOP)).toEqual([{ watchId: "tw1" }]);
    expect(calls(CMD.FOCUS_TERMINAL_REVOKE)).toEqual([{ threadId: "t1" }]);
    expect(useFocusTerminalStore.getState().byThread.t1).toBeUndefined();
  });

  it("does not start the focus session when a terminal cannot be watched", async () => {
    route({ [CMD.FOCUS_TERMINAL_WATCH_START]: "terminal session not found" });
    useFocusStore.getState().setTerminals("t1", [ssh]);

    await useFocusStore.getState().start("t1", false);

    expect(useFocusStore.getState().sessionByThread.t1).toBeUndefined();
    expect(useFocusStore.getState().errorByThread.t1).toContain("terminal session not found");
  });

  it("a draft grants its terminals only once it becomes a real thread, and the turn lists them", async () => {
    useFocusStore.getState().setTerminals(DRAFT_FOCUS_KEY, [ssh]);
    useFocusStore.getState().setTerminalRules(DRAFT_FOCUS_KEY, execRules);
    await useFocusStore.getState().start(DRAFT_FOCUS_KEY, false);
    expect(calls(CMD.FOCUS_TERMINAL_GRANT)).toEqual([]);

    const request = useFocusStore.getState().consumeForSend("t9");

    expect(calls(CMD.FOCUS_TERMINAL_GRANT)).toEqual([{ threadId: "t9", shellIds: ["term-ssh"] }]);
    expect(request.terminals).toEqual([
      { shell_id: "term-ssh", label: "bash ~ · SSH", writable: true },
    ]);
    expect(useFocusTerminalStore.getState().byThread.t9).toBeTruthy();
    expect(useFocusTerminalStore.getState().byThread[DRAFT_FOCUS_KEY]).toBeUndefined();
  });

  it("leaves terminals out of the turn when none are watched", () => {
    useFocusStore.getState().setSystemPrompt("t1", "盯着");
    expect(useFocusStore.getState().consumeForSend("t1")).toEqual({ system_prompt: "盯着" });
  });
});
