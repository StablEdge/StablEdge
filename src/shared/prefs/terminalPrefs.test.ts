import { describe, expect, it } from "vitest";
import {
  DEFAULT_TERMINAL_CMD_COMMAND_LINE,
  DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE,
  PREF_KEY_TERMINAL_CMD_COMMAND_LINE,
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
