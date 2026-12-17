import { describe, expect, it } from "vitest";
import { terminalShellLabel, terminalTabTitle, folderNameFromCwd } from "./terminalDisplay";
import type { TerminalSessionInfo } from "../../generated/commands";

function mockSession(partial: Partial<TerminalSessionInfo> = {}): TerminalSessionInfo {
  return {
    shell_id: "term-1",
    owner: "user",
    kind: "local",
    shell: "power_shell",
    status: "running",
    command: "",
    cwd: "D:\\projects\\my-app",
    created_at_ms: 1_700_000_000_000,
    exit_code: null,
    process_id: 12345,
    log_path: "D:\\projects\\my-app\\.stabledge\\.cache\\terminal_log\\term-1.txt",
    ...partial,
  };
}

describe("terminalDisplay", () => {
  it("uses Agent Shell label for agent-owned sessions", () => {
    expect(terminalShellLabel(mockSession({ owner: "agent", shell: "cmd" }))).toBe("Agent Shell");
  });

  it("uses platform shell label for user sessions", () => {
    expect(terminalShellLabel(mockSession({ shell: "cmd" }))).toBe("CMD");
    expect(terminalShellLabel(mockSession({ shell: "bash" }))).toBe("Bash");
    expect(terminalShellLabel(mockSession({ shell: "power_shell" }))).toBe("PowerShell");
  });

  it("labels ssh sessions as SSH regardless of shell kind", () => {
    expect(terminalShellLabel(mockSession({ kind: "ssh", shell: "power_shell" }))).toBe("SSH");
    expect(terminalTabTitle(mockSession({ kind: "ssh", cwd: "/srv/my-proj" }))).toBe("SSH my-proj");
  });

  it("builds tab title with folder name suffix", () => {
    expect(terminalTabTitle(mockSession({ cwd: "D:\\projects\\my-app" }))).toBe(
      "PowerShell my-app",
    );
    expect(terminalTabTitle(mockSession({ owner: "agent", cwd: "/home/user/workspace" }))).toBe(
      "Agent Shell workspace",
    );
  });

  it("extracts folder name from cwd", () => {
    expect(folderNameFromCwd("D:\\projects\\my-app\\")).toBe("my-app");
    expect(folderNameFromCwd("/tmp/")).toBe("tmp");
  });
});
