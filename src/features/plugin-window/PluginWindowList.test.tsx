import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWindowChangedPayload, PluginWindowInfo } from "../../platform/pluginWindows";
import { PluginWindowList } from "./PluginWindowList";
import { FIXTURE_HANDLE, FIXTURE_PLUGIN_ID, FIXTURE_WINDOW_ID } from "./testFixtures";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<PluginWindowInfo[]>>(),
  focus: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
  changed: [] as Array<(payload: PluginWindowChangedPayload) => void>,
  unlisten: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../platform/pluginWindows", () => ({
  listPluginWindows: mocks.list,
  focusPluginWindow: mocks.focus,
  closePluginWindow: mocks.close,
  listenPluginWindowChanged: vi.fn(
    async (handler: (payload: PluginWindowChangedPayload) => void) => {
      mocks.changed.push(handler);
      return mocks.unlisten;
    },
  ),
}));

function info(overrides: Partial<PluginWindowInfo> = {}): PluginWindowInfo {
  return {
    window_handle: FIXTURE_HANDLE,
    plugin_id: FIXTURE_PLUGIN_ID,
    window_id: FIXTURE_WINDOW_ID,
    title: "Demo · Float",
    taskbar: true,
    always_on_top: false,
    ...overrides,
  };
}

function buttonIn(handle: string, label: string): HTMLElement {
  const row = document.querySelector(`[data-plugin-window-item="${handle}"]`);
  const button = [...(row?.querySelectorAll("button") ?? [])].find(
    (item) => item.textContent === label,
  );
  if (!button) throw new Error(`button ${label} missing`);
  return button;
}

beforeEach(() => {
  mocks.list.mockReset();
  mocks.focus.mockClear();
  mocks.close.mockClear();
  mocks.unlisten.mockClear();
  mocks.changed.length = 0;
});

describe("PluginWindowList", () => {
  it("renders nothing while no plugin window is open", async () => {
    mocks.list.mockResolvedValue([]);
    const view = render(<PluginWindowList />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
    expect(view.container.innerHTML).toBe("");
  });

  it("focuses and closes a window by its handle", async () => {
    mocks.list.mockResolvedValue([info(), info({ window_handle: "pw-2", taskbar: false })]);
    render(<PluginWindowList />);
    await screen.findAllByText("Demo · Float");
    expect(screen.getByText("pluginWindow.hiddenFromTaskbar")).toBeTruthy();

    fireEvent.click(buttonIn(FIXTURE_HANDLE, "pluginWindow.focus"));
    await waitFor(() =>
      expect(mocks.focus).toHaveBeenCalledWith({ window_handle: FIXTURE_HANDLE }),
    );
    await waitFor(() =>
      expect(buttonIn("pw-2", "pluginWindow.close")).not.toHaveProperty("disabled", true),
    );
    fireEvent.click(buttonIn("pw-2", "pluginWindow.close"));
    await waitFor(() => expect(mocks.close).toHaveBeenCalledWith({ window_handle: "pw-2" }));
  });

  it("refreshes on plugin_window_changed and unsubscribes on unmount", async () => {
    mocks.list.mockResolvedValueOnce([info()]).mockResolvedValueOnce([]);
    const view = render(<PluginWindowList />);
    await screen.findByText("Demo · Float");
    await waitFor(() => expect(mocks.changed).toHaveLength(1));
    act(() => {
      mocks.changed[0]({
        handle: FIXTURE_HANDLE,
        plugin_id: FIXTURE_PLUGIN_ID,
        window_id: FIXTURE_WINDOW_ID,
        state: "closed",
        reason: "user",
      });
    });
    await waitFor(() => expect(view.container.innerHTML).toBe(""));
    expect(mocks.list).toHaveBeenCalledTimes(2);
    view.unmount();
    await waitFor(() => expect(mocks.unlisten).toHaveBeenCalledTimes(1));
  });
});
