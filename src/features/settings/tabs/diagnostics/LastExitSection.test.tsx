import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../../platform/commands";
import { LastExitSection } from "./LastExitSection";

const mocks = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  invokeCmd: vi.fn(),
  mac: false,
}));

vi.mock("../../../../platform/os", () => ({ isMacOS: () => mocks.mac }));

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCommand: mocks.invokeCommand,
  invokeCmd: mocks.invokeCmd,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  }),
}));

const panicEnd = {
  kind: "session_end",
  reason: "panic",
  at: "2026-11-10T08:00:00.000Z",
  session: "s-1",
  version: "0.4.5",
  started_at: "2026-11-10T07:00:00.000Z",
  location: "src/lib.rs:12:5",
  thread: "main",
  payload: "boom",
  detail: null,
};

function withCommandResults(lastExit: unknown, bundle: unknown = null) {
  mocks.invokeCommand.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.DIAGNOSTICS_LAST_EXIT_GET) return lastExit;
    if (cmd === CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT) return bundle;
    throw new Error(`unexpected ${cmd}`);
  });
}

describe("LastExitSection", () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
    mocks.invokeCmd.mockReset();
    mocks.mac = false;
  });

  it("shows time, reason and location of an abnormal previous exit", async () => {
    withCommandResults({ previous: panicEnd, abnormal: true, incidents: [] });
    render(<LastExitSection />);

    expect(await screen.findByText("lastExit.abnormalTitle")).toBeInTheDocument();
    const summary = screen.getByText(/lastExit\.abnormalSummary/);
    expect(summary).toHaveTextContent("lastExit.reason.panic");
    expect(summary).toHaveTextContent("src/lib.rs:12:5");
    expect(screen.getByText("boom")).toBeInTheDocument();
  });

  it("falls back to unknown location for an unclean exit and lists incidents", async () => {
    withCommandResults({
      previous: { ...panicEnd, reason: "unclean", location: null, payload: null },
      abnormal: true,
      incidents: [
        {
          ...panicEnd,
          kind: "incident",
          reason: "renderer_crash",
          location: null,
          detail: "Crashed main",
        },
      ],
    });
    render(<LastExitSection />);

    const summary = await screen.findByText(/lastExit\.abnormalSummary/);
    expect(summary).toHaveTextContent("lastExit.reason.unclean");
    expect(summary).toHaveTextContent("lastExit.unknownPlace");
    expect(screen.getByText(/lastExit\.reason\.renderer_crash/)).toHaveTextContent("Crashed main");
  });

  it("shows a plain status line after a normal exit", async () => {
    withCommandResults({
      previous: { ...panicEnd, reason: "tray_exit", location: null, payload: null },
      abnormal: false,
      incidents: [],
    });
    render(<LastExitSection />);

    const line = await screen.findByText(/lastExit\.normal/);
    expect(line).toHaveTextContent("lastExit.reason.tray_exit");
    expect(line).not.toHaveTextContent("tray_exitMac");
    expect(screen.getByText("lastExit.statusTitle")).toBeInTheDocument();
  });

  it("macOS 上「托盘退出」说成菜单栏图标，其它原因不变", async () => {
    mocks.mac = true;
    withCommandResults({
      previous: { ...panicEnd, reason: "tray_exit", location: null, payload: null },
      abnormal: false,
      incidents: [{ ...panicEnd, kind: "incident", reason: "renderer_crash", location: null }],
    });
    render(<LastExitSection />);

    expect(await screen.findByText(/lastExit\.normal/)).toHaveTextContent(
      "lastExit.reason.tray_exitMac",
    );
    expect(screen.getByText(/lastExit\.reason\.renderer_crash/)).toBeInTheDocument();
  });

  it("packs logs and shows where the zip was saved", async () => {
    const path = "/tmp/out/stabledge-logs.zip";
    withCommandResults(
      { previous: null, abnormal: false, incidents: [] },
      { path, files: ["manifest.json"], total_bytes: 1, truncated: true },
    );
    render(<LastExitSection />);

    await screen.findByText("lastExit.none");
    fireEvent.click(screen.getByRole("button", { name: /logBundle\.action/ }));
    await waitFor(() =>
      expect(mocks.invokeCommand).toHaveBeenCalledWith(CMD.DIAGNOSTICS_LOG_BUNDLE_EXPORT),
    );
    expect(await screen.findByText(/logBundle\.saved/)).toHaveTextContent(path);
    expect(screen.getByText("logBundle.truncated")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /logBundle\.reveal/ }));
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, { path });
  });

  it("shows the host error when packing fails", async () => {
    mocks.invokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.DIAGNOSTICS_LAST_EXIT_GET) {
        return { previous: null, abnormal: false, incidents: [] };
      }
      throw new Error("disk full");
    });
    render(<LastExitSection />);

    await screen.findByText("lastExit.none");
    fireEvent.click(screen.getByRole("button", { name: /logBundle\.action/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
  });
});
