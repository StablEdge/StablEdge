import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginFileInstallHost } from "./PluginFileInstallHost";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const previewPluginPackage = vi.hoisted(() => vi.fn());
const listPlugins = vi.hoisted(() => vi.fn(() => Promise.resolve<unknown[]>([])));
const installPlugin = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const setPluginEnabled = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/pluginWorkspace", () => ({ previewPluginPackage }));
vi.mock("../knowledge-plugins/api", () => ({ listPlugins, installPlugin, setPluginEnabled }));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("../knowledge-plugins/PluginInstallPreview", () => ({
  PluginInstallPreview: ({
    manifest,
    onCancel,
    onConfirm,
  }: {
    manifest: { plugin_id: string };
    onCancel: () => void;
    onConfirm: (selection: [], enableAfterInstall: boolean, approveTrusted: boolean) => void;
  }) => (
    <>
      <span>review:{manifest.plugin_id}</span>
      <button type="button" onClick={onCancel}>
        cancel
      </button>
      <button type="button" onClick={() => onConfirm([], false, false)}>
        install
      </button>
    </>
  ),
}));

beforeEach(() => {
  previewPluginPackage.mockReset();
  previewPluginPackage.mockImplementation((path: string) =>
    Promise.resolve({ plugin_id: path.includes("b") ? "com.acme.b" : "com.acme.a" }),
  );
  installPlugin.mockClear();
});

afterEach(() => usePluginFileOpenStore.setState({ queue: [] }));

describe("PluginFileInstallHost", () => {
  it("opens the review for the queued package and moves on after cancel", async () => {
    render(<PluginFileInstallHost />);
    act(() => usePluginFileOpenStore.getState().enqueue(["C:\\a.seplugin", "C:\\b.seplugin"]));

    expect(await screen.findByText("review:com.acme.a")).toBeInTheDocument();
    fireEvent.click(screen.getByText("cancel"));

    expect(await screen.findByText("review:com.acme.b")).toBeInTheDocument();
    expect(installPlugin).not.toHaveBeenCalled();
  });

  it("installs only after the user confirms in the review", async () => {
    render(<PluginFileInstallHost />);
    act(() => usePluginFileOpenStore.getState().enqueue(["C:\\a.seplugin"]));

    fireEvent.click(await screen.findByText("install"));
    await waitFor(() =>
      expect(installPlugin).toHaveBeenCalledWith("C:\\a.seplugin", false, [], false),
    );
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([]));
    expect(setPluginEnabled).not.toHaveBeenCalled();
  });

  it("shows why a broken package can't be installed", async () => {
    previewPluginPackage.mockRejectedValueOnce(new Error("bad zip"));
    render(<PluginFileInstallHost />);
    act(() => usePluginFileOpenStore.getState().enqueue(["C:\\a.seplugin"]));

    expect(await screen.findByText("plugins.fileOpen.errorTitle")).toBeInTheDocument();
    fireEvent.click(screen.getByText("plugins.fileOpen.close"));
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([]));
  });
});
