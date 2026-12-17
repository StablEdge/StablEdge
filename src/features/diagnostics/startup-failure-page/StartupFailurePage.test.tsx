import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { StartupFailurePage } from "./StartupFailurePage";
import {
  STARTUP_FAILURE_COPY,
  startupFailureKind,
  type StartupFailureKind,
} from "./startupFailureCopy";

const mocks = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  getAppVersionInfo: vi.fn(),
  copyText: vi.fn(),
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
  getAppVersionInfo: mocks.getAppVersionInfo,
}));

vi.mock("../../../components/Chat/messageText", () => ({
  copyText: mocks.copyText,
}));

vi.mock("../../../components/chrome/CustomTitlebar", () => ({
  CustomTitlebar: ({ onCloseRequest }: { onCloseRequest?: () => void }) => (
    <button type="button" onClick={onCloseRequest}>
      titlebar-close
    </button>
  ),
}));

vi.mock("./brand", () => ({
  startupBrand: () => ({ name: "BrandX", logoSrc: "data:image/png;base64,AAAA" }),
}));

const baseFailure = {
  code: "STARTUP_FAILED",
  message: "startup failed",
  tier: "fatal" as const,
  playbook_section: "data-lifecycle.md §6",
  user_action: "generic recovery",
};

const CODE_BY_KIND: Readonly<Record<StartupFailureKind, string>> = {
  pathMigration: ERROR_CODE.SCOPE_PATH_MIGRATION_FAILED,
  uiPrefs: ERROR_CODE.UI_PREF_SCHEMA_MIGRATION_FAILED,
  tooNew: "STORAGE_SCHEMA_TOO_NEW",
  unreadable: "STORAGE_SCHEMA_UNREADABLE",
  componentMissing: ERROR_CODE.RESOURCE_SIDECAR_BINARY_MISSING,
  checkFailed: ERROR_CODE.DIAGNOSTICS_OP_FAILED,
  unknown: "STARTUP_FAILED",
};

function renderKind(kind: StartupFailureKind) {
  return render(<StartupFailurePage failure={{ ...baseFailure, code: CODE_BY_KIND[kind] }} />);
}

/** 按命令名回不同结果；没列到的命令一律成功返回 undefined。 */
function routeCommands(routes: Partial<Record<string, () => Promise<unknown>>>) {
  mocks.invokeCommand.mockImplementation((cmd: string) => routes[cmd]?.() ?? Promise.resolve());
}

function calledCommands(): string[] {
  return mocks.invokeCommand.mock.calls.map(([cmd]) => cmd as string);
}

describe("startupFailureKind", () => {
  it("groups host codes into user-facing failure kinds", () => {
    expect(startupFailureKind(ERROR_CODE.SCOPE_PATH_MIGRATION_FAILED)).toBe("pathMigration");
    expect(startupFailureKind(ERROR_CODE.UI_PREF_SCHEMA_MIGRATION_FAILED)).toBe("uiPrefs");
    expect(startupFailureKind("STORAGE_FORMAT_TOO_NEW")).toBe("tooNew");
    expect(startupFailureKind("STORAGE_INTEGRITY_CHECK_FAILED")).toBe("unreadable");
    expect(startupFailureKind(ERROR_CODE.RESOURCE_SIDECAR_BINARY_MISSING)).toBe("componentMissing");
    expect(startupFailureKind(ERROR_CODE.DIAGNOSTICS_OP_FAILED)).toBe("checkFailed");
    expect(startupFailureKind("STARTUP_FAILED")).toBe("unknown");
  });
});

describe("StartupFailurePage", () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
    routeCommands({});
    mocks.getAppVersionInfo.mockReset();
    mocks.getAppVersionInfo.mockResolvedValue({ version: "0.4.2", platform: "windows-x86_64" });
    mocks.copyText.mockReset();
    mocks.copyText.mockResolvedValue(true);
  });

  it.each(Object.keys(CODE_BY_KIND) as StartupFailureKind[])(
    "renders title, label, steps and the right buttons for %s",
    (kind) => {
      const copy = STARTUP_FAILURE_COPY[kind];
      renderKind(kind);

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(copy.title);
      expect(screen.getByText(`startup.badgeQuiet · ${copy.label}`)).toBeInTheDocument();
      expect(screen.getByText(copy.summary)).toBeInTheDocument();
      for (const step of copy.steps) {
        expect(screen.getByText(step)).toBeInTheDocument();
      }
      const exitButton = screen.queryByRole("button", { name: "startup.action.exit" });
      const relaunchButton = screen.queryByRole("button", { name: "startup.action.relaunch" });
      expect(Boolean(exitButton)).toBe(copy.primary === "exit");
      expect(Boolean(relaunchButton)).toBe(copy.primary === "relaunch" || !!copy.secondaryRelaunch);
      expect(Boolean(screen.queryByRole("button", { name: "startup.action.resetUiPrefs" }))).toBe(
        kind === "uiPrefs",
      );
      expect(screen.queryByText(/reset.*all|resetAll/i)).not.toBeInTheDocument();
    },
  );

  it("explains unreadable storage in plain steps instead of internal docs", () => {
    renderKind("unreadable");

    expect(screen.getByText("startup.kind.unreadable.step1")).toBeInTheDocument();
    expect(screen.queryByText(/data-lifecycle\.md/)).not.toBeInTheDocument();
    expect(screen.queryByText("generic recovery")).not.toBeInTheDocument();
  });

  it("shows the brand from the adapter and keeps the data-safe note in the aside", async () => {
    render(<StartupFailurePage failure={baseFailure} />);

    expect(screen.getByText("BrandX")).toBeInTheDocument();
    expect(document.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,AAAA");
    expect(await screen.findByText("v0.4.2")).toBeInTheDocument();
    expect(screen.getByText("startup.dataSafeTitle")).toBeInTheDocument();
    expect(screen.getByText("startup.dataSafe")).toBeInTheDocument();
  });

  it("relaunches through the registered command for every failure kind", async () => {
    render(<StartupFailurePage failure={baseFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.relaunch" }));

    await waitFor(() => {
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.APP_RELAUNCH);
    });
  });

  it("quits instead of relaunching when restarting cannot help", async () => {
    renderKind("componentMissing");

    fireEvent.click(screen.getByRole("button", { name: "startup.action.exit" }));

    await waitFor(() => {
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT);
    });
    expect(calledCommands()).not.toContain(CMD.APP_RELAUNCH);
  });

  it("quits the app from the titlebar close button", async () => {
    render(<StartupFailurePage failure={baseFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "titlebar-close" }));

    await waitFor(() => {
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT);
    });
  });

  it("shows quit failures inline", async () => {
    routeCommands({ [CMD.APP_EXIT]: () => Promise.reject(new Error("exit denied")) });
    renderKind("tooNew");

    fireEvent.click(screen.getByRole("button", { name: "startup.action.exit" }));

    expect(await screen.findByText("startup.action.exitFailed:exit denied")).toHaveAttribute(
      "role",
      "alert",
    );
  });

  it("copies code, version, playbook section and message for support", async () => {
    render(<StartupFailurePage failure={{ ...baseFailure, code: "STORAGE_SCHEMA_TOO_NEW" }} />);
    expect(await screen.findByText("v0.4.2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "startup.action.copyDetails" }));

    await waitFor(() => {
      expect(mocks.copyText).toHaveBeenCalledWith(
        "code: STORAGE_SCHEMA_TOO_NEW\nversion: 0.4.2\nplaybook: data-lifecycle.md §6\nmessage: startup failed",
      );
    });
    expect(
      await screen.findByRole("button", { name: "startup.action.copied" }),
    ).toBeInTheDocument();
  });

  it("tells the user when copying fails and opens the details to copy by hand", async () => {
    mocks.copyText.mockResolvedValueOnce(false);
    render(<StartupFailurePage failure={baseFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.copyDetails" }));

    expect(await screen.findByText("startup.action.copyFailed")).toHaveAttribute("role", "alert");
    expect(screen.getByText("startup failed")).toBeInTheDocument();
  });

  it("expands technical details in place only when asked", async () => {
    render(<StartupFailurePage failure={baseFailure} />);
    await screen.findByText("v0.4.2");
    const toggle = screen.getByRole("button", { name: "startup.details.titleShort" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("startup failed")).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("STARTUP_FAILED")).toBeInTheDocument();
    expect(screen.getByText("0.4.2 (windows-x86_64)")).toBeInTheDocument();
    expect(screen.getByText("startup.details.playbook")).toBeInTheDocument();
    expect(screen.getByText("data-lifecycle.md §6")).toBeInTheDocument();
    expect(screen.getByText("startup failed")).toBeInTheDocument();
  });

  it("surfaces relaunch failures without hiding the recovery page", async () => {
    routeCommands({ [CMD.APP_RELAUNCH]: () => Promise.reject(new Error("relaunch denied")) });
    renderKind("pathMigration");

    fireEvent.click(screen.getByRole("button", { name: "startup.action.relaunch" }));

    expect(
      await screen.findByText("startup.action.relaunchFailed:relaunch denied"),
    ).toHaveAttribute("role", "alert");
    expect(screen.getByText("startup.kind.pathMigration.step3")).toBeInTheDocument();
  });

  it("opens the data folder through the AppState-free command", async () => {
    render(<StartupFailurePage failure={baseFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.openDataDir" }));

    await waitFor(() => {
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.DIAGNOSTICS_DATA_DIR_OPEN);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows data folder failures inline", async () => {
    routeCommands({
      [CMD.DIAGNOSTICS_DATA_DIR_OPEN]: () => Promise.reject(new Error("no explorer")),
    });
    render(<StartupFailurePage failure={baseFailure} />);

    fireEvent.click(screen.getByRole("button", { name: "startup.action.openDataDir" }));

    expect(await screen.findByText("startup.action.openDataDirFailed:no explorer")).toHaveAttribute(
      "role",
      "alert",
    );
  });
});
