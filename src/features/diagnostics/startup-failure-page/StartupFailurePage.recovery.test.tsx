import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { StartupFailurePage } from "./StartupFailurePage";

// 「只重置界面偏好」与「打包日志」两条恢复流程；页面结构与其他按钮见 StartupFailurePage.test.tsx。

const mocks = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { error?: string; path?: string }) =>
      values ? `${key}:${values.error ?? values.path ?? ""}` : key,
  }),
}));

vi.mock("../../../platform/invoke", () => ({
  invokeCommand: mocks.invokeCommand,
  invokeCmd: vi.fn(),
}));

vi.mock("../../../api/appInfo", () => ({
  getAppVersionInfo: vi.fn().mockResolvedValue({ version: "0.4.2", platform: "windows-x86_64" }),
}));

vi.mock("../../../components/Chat/messageText", () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../../components/chrome/CustomTitlebar", () => ({
  CustomTitlebar: () => <div data-testid="titlebar" />,
}));

vi.mock("./brand", () => ({
  startupBrand: () => ({ name: "BrandX", logoSrc: null }),
}));

const uiPrefsFailure = {
  code: ERROR_CODE.UI_PREF_SCHEMA_MIGRATION_FAILED,
  message: "ui prefs schema v9 is newer than v3",
  tier: "fatal" as const,
  playbook_section: "data-lifecycle.md §6.2",
  user_action: "reset ui prefs",
};

const BACKUP_PATH = "C:\\data\\ui_prefs.db.bak-20250101-000000";

function routeCommands(routes: Partial<Record<string, () => Promise<unknown>>>) {
  mocks.invokeCommand.mockImplementation((cmd: string) => routes[cmd]?.() ?? Promise.resolve());
}

function calledCommands(): string[] {
  return mocks.invokeCommand.mock.calls.map(([cmd]) => cmd as string);
}

describe("StartupFailurePage · reset interface preferences", () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
    routeCommands({
      [CMD.DIAGNOSTICS_UI_PREFS_RESET]: () => Promise.resolve({ backupPath: BACKUP_PATH }),
    });
  });

  it("asks first, explaining that nothing is deleted", () => {
    render(<StartupFailurePage failure={uiPrefsFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.resetUiPrefs" }));

    expect(screen.getByText("startup.reset.confirmTitle")).toBeInTheDocument();
    expect(screen.getByText("startup.reset.confirmBody")).toBeInTheDocument();
    expect(calledCommands()).not.toContain(CMD.DIAGNOSTICS_UI_PREFS_RESET);
  });

  it("does nothing when the user cancels", () => {
    render(<StartupFailurePage failure={uiPrefsFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.resetUiPrefs" }));
    fireEvent.click(screen.getByRole("button", { name: "startup.reset.cancel" }));

    expect(screen.queryByText("startup.reset.confirmTitle")).not.toBeInTheDocument();
    expect(calledCommands()).not.toContain(CMD.DIAGNOSTICS_UI_PREFS_RESET);
  });

  it("renames to a backup, shows its path, then relaunches", async () => {
    render(<StartupFailurePage failure={uiPrefsFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.resetUiPrefs" }));
    fireEvent.click(screen.getByRole("button", { name: "startup.reset.confirm" }));

    expect(await screen.findByText(`startup.reset.done:${BACKUP_PATH}`)).toHaveAttribute(
      "role",
      "status",
    );
    await waitFor(() => {
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.APP_RELAUNCH);
    });
    const commands = calledCommands();
    expect(commands.indexOf(CMD.DIAGNOSTICS_UI_PREFS_RESET)).toBeGreaterThanOrEqual(0);
    expect(commands.indexOf(CMD.DIAGNOSTICS_UI_PREFS_RESET)).toBeLessThan(
      commands.indexOf(CMD.APP_RELAUNCH),
    );
  });

  it("reports a refused reset inline and does not relaunch", async () => {
    routeCommands({
      [CMD.DIAGNOSTICS_UI_PREFS_RESET]: () =>
        Promise.reject(new Error("DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED")),
    });
    render(<StartupFailurePage failure={uiPrefsFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.resetUiPrefs" }));
    fireEvent.click(screen.getByRole("button", { name: "startup.reset.confirm" }));

    expect(
      await screen.findByText(
        "startup.action.resetUiPrefsFailed:DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED",
      ),
    ).toHaveAttribute("role", "alert");
    expect(calledCommands()).not.toContain(CMD.APP_RELAUNCH);
    expect(screen.getByRole("button", { name: "startup.action.resetUiPrefs" })).toBeEnabled();
  });
});

describe("StartupFailurePage · pack logs", () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
  });

  it("packs logs with the existing command and stays quiet when the user cancels", async () => {
    routeCommands({ [CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT]: () => Promise.resolve(null) });
    render(<StartupFailurePage failure={uiPrefsFailure} />);
    const button = screen.getByRole("button", { name: "logBundle.action" });

    fireEvent.click(button);

    await waitFor(() => {
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT);
    });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows where the bundle was saved and whether it was truncated", async () => {
    routeCommands({
      [CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT]: () =>
        Promise.resolve({ path: "C:\\Users\\me\\logs.zip", truncated: true }),
    });
    render(<StartupFailurePage failure={uiPrefsFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "logBundle.action" }));

    expect(await screen.findByText("logBundle.saved:C:\\Users\\me\\logs.zip")).toBeInTheDocument();
    expect(screen.getByText("logBundle.truncated")).toBeInTheDocument();
    expect(screen.queryByText("logBundle.reveal")).not.toBeInTheDocument();
  });

  it("shows packing failures inline", async () => {
    routeCommands({
      [CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT]: () => Promise.reject(new Error("disk full")),
    });
    render(<StartupFailurePage failure={uiPrefsFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "logBundle.action" }));

    expect(await screen.findByText("logBundle.failed:disk full")).toHaveAttribute("role", "alert");
  });
});
