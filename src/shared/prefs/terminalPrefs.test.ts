import { describe, expect, it } from "vitest";
import {
  DEFAULT_TERMINAL_CMD_COMMAND_LINE,
  DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE,
  defaultTerminalShell,
  PREF_KEY_TERMINAL_CMD_COMMAND_LINE,
  PREF_KEY_TERMINAL_DEFAULT_SHELL,
  PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE,
  terminalCommandLineFor,
} from "./terminalPrefs";

describe("terminal profile defaults", () => {
  it("loads user profiles by default", () => {
    expect(DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE).not.toContain("-NoProfile");
    expect(DEFAULT_TERMINAL_CMD_COMMAND_LINE).not.toContain("/D");
  });

  it("migrates the previous isolated defaults for existing users", () => {
    expect(
      terminalCommandLineFor("power_shell", {
        [PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE]: "powershell.exe -NoLogo -NoProfile -NoExit",
      }),
    ).toBe(DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE);
    expect(
      terminalCommandLineFor("cmd", {
        [PREF_KEY_TERMINAL_CMD_COMMAND_LINE]: "cmd.exe /Q /D /K",
      }),
    ).toBe(DEFAULT_TERMINAL_CMD_COMMAND_LINE);
  });

  it("preserves explicit custom command lines", () => {
    expect(
      terminalCommandLineFor("power_shell", {
        [PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE]: "pwsh.exe -NoExit",
      }),
    ).toBe("pwsh.exe -NoExit");
  });
});

describe("default terminal shell", () => {
  const stored = (shell: string) => ({ [PREF_KEY_TERMINAL_DEFAULT_SHELL]: shell });

  it("is always bash on Linux, whatever the stored preference says", () => {
    expect(defaultTerminalShell({}, true)).toBe("bash");
    expect(defaultTerminalShell(stored("power_shell"), true)).toBe("bash");
    expect(defaultTerminalShell(stored("cmd"), true)).toBe("bash");
  });

  it("keeps the PowerShell default and the stored choice elsewhere", () => {
    expect(defaultTerminalShell({}, false)).toBe("power_shell");
    expect(defaultTerminalShell(stored("cmd"), false)).toBe("cmd");
    expect(defaultTerminalShell(stored("nope"), false)).toBe("power_shell");
  });

  it("has no Windows command line to send along with bash", () => {
    expect(terminalCommandLineFor(defaultTerminalShell({}, true), {})).toBeUndefined();
  });
});
