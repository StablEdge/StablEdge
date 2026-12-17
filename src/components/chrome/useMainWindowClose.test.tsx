import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import { useOfficeUnsavedGuardStore } from "../../features/office-save/officeUnsavedGuard";
import { PREF_KEY_CLOSE_BEHAVIOR } from "./closeBehavior";
import { useMainWindowClose } from "./useMainWindowClose";

const invokeCommand = vi.hoisted(() => vi.fn());
type HostListener = (event?: { payload: unknown }) => void;
const listeners = vi.hoisted(() => new Map<string, HostListener>());
const unlisten = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCommand }));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope",
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: HostListener) => {
    listeners.set(name, handler);
    return Promise.resolve(unlisten);
  }),
}));

function fireHostClose() {
  act(() => listeners.get(EVENT.HOST.MAIN_CLOSE_REQUESTED)?.());
}

function fireTrayExit(requestId: number) {
  act(() => listeners.get(EVENT.HOST.TRAY_EXIT_REQUESTED)?.({ payload: requestId }));
}

const trayReply = (requestId: number, response: string) =>
  [CMD.WINDOW_TRAY_EXIT_RESPOND, { requestId, response }] as const;

function dirtyNote() {
  const note = {
    ...newFileTab("C:/w/note.md"),
    loading: false,
    original: "old",
    content: "new",
    dirty: true,
  };
  useEditorStore.setState({ tabs: [note], activeKey: note.id });
}

describe("useMainWindowClose", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue(undefined);
    listeners.clear();
    unlisten.mockClear();
    useUiPreferences.setState({ values: {} });
    useEditorStore.setState({ tabs: [], activeKey: null });
    useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  });

  it("退出偏好下：有 Office 未保存修改先拦住弹确认，选「不保存」才 APP_EXIT；没有则直接退出", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "exit" } });
    const deck = { ...newFileTab("C:/w/deck.pptx"), fileKind: "office" as const, dirty: true };
    useEditorStore.setState({ tabs: [deck], activeKey: deck.id });
    renderHook(() => useMainWindowClose(true));

    fireHostClose();
    await waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    expect(invokeCommand).not.toHaveBeenCalledWith(CMD.APP_EXIT);

    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT));

    // 丢弃后已无未保存：再次关闭不弹框，直接退出。
    invokeCommand.mockClear();
    fireHostClose();
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT));
    expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull();
  });

  it("退出偏好下：文本文件有未保存修改同样先确认，选「不保存」才 APP_EXIT", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "exit" } });
    dirtyNote();
    renderHook(() => useMainWindowClose(true));

    fireHostClose();
    await waitFor(() =>
      expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual(["C:/w/note.md"]),
    );
    expect(invokeCommand).not.toHaveBeenCalledWith(CMD.APP_EXIT);

    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT));
  });

  it("退出前取消：不退出、也不落盘「记住」偏好；收托盘不拦", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "ask" } });
    const deck = { ...newFileTab("C:/w/deck.pptx"), fileKind: "office" as const, dirty: true };
    useEditorStore.setState({ tabs: [deck], activeKey: deck.id });
    const { result } = renderHook(() => useMainWindowClose(true));

    fireHostClose();
    act(() => result.current.choose("exit", true));
    await waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invokeCommand).not.toHaveBeenCalled();

    fireHostClose();
    act(() => result.current.choose("tray", false));
    await waitFor(() =>
      expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_HIDE_TO_TRAY, expect.any(Object)),
    );
    expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull();
  });

  it("宿主发来关闭请求且偏好为询问时弹确认框", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "ask" } });
    const { result } = renderHook(() => useMainWindowClose(true));
    expect(result.current.dialogOpen).toBe(false);
    fireHostClose();
    expect(result.current.dialogOpen).toBe(true);
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("托盘「退出」：没有未保存的文件时直接回话 exit，不弹框", async () => {
    renderHook(() => useMainWindowClose(true));
    fireTrayExit(3);
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(...trayReply(3, "exit")));
    expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull();
  });

  it("托盘「退出」：有未保存的文件先回话 waiting 并弹框，取消回话 cancel", async () => {
    dirtyNote();
    renderHook(() => useMainWindowClose(true));
    fireTrayExit(4);
    await waitFor(() =>
      expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual(["C:/w/note.md"]),
    );
    expect(invokeCommand).toHaveBeenCalledWith(...trayReply(4, "waiting"));
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(...trayReply(4, "cancel")));
    expect(invokeCommand).not.toHaveBeenCalledWith(...trayReply(4, "exit"));
  });

  it("托盘「退出」：选「不保存」后回话 exit", async () => {
    dirtyNote();
    renderHook(() => useMainWindowClose(true));
    fireTrayExit(5);
    await waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(...trayReply(5, "exit")));
  });

  it("托盘「退出」：已有确认框开着时只回话 waiting，不另弹", async () => {
    dirtyNote();
    const resolve = vi.fn();
    useOfficeUnsavedGuardStore.setState({ pending: { paths: ["C:/w/other.ts"], resolve } });
    renderHook(() => useMainWindowClose(true));
    fireTrayExit(6);
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(...trayReply(6, "waiting")));
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual(["C:/w/other.ts"]);
    expect(invokeCommand).toHaveBeenCalledTimes(1);
  });

  it("非主窗口不监听宿主关闭请求", () => {
    renderHook(() => useMainWindowClose(false));
    expect(listeners.has(EVENT.HOST.MAIN_CLOSE_REQUESTED)).toBe(false);
  });

  it("标题栏 × 按偏好分派：缺省收托盘、exit 直接退出", async () => {
    const { result } = renderHook(() => useMainWindowClose(true));
    act(() => result.current.request());
    await waitFor(() =>
      expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_HIDE_TO_TRAY, expect.any(Object)),
    );
    expect(result.current.dialogOpen).toBe(false);

    invokeCommand.mockClear();
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "exit" } });
    act(() => result.current.request());
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT));
  });

  it("确认框选「退出」并记住：先落盘偏好再退出", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "ask" } });
    const { result } = renderHook(() => useMainWindowClose(true));
    fireHostClose();
    act(() => result.current.choose("exit", true));
    expect(result.current.dialogOpen).toBe(false);
    await waitFor(() => expect(invokeCommand).toHaveBeenCalledWith(CMD.APP_EXIT));
    expect(invokeCommand.mock.calls[0]).toEqual([
      CMD.UI_PREF_SET,
      { key: PREF_KEY_CLOSE_BEHAVIOR, value: "exit", scopeToken: "scope" },
    ]);
    expect(useUiPreferences.getState().values[PREF_KEY_CLOSE_BEHAVIOR]).toBe("exit");
  });

  it("确认框选「托盘」不记住：不写偏好，只收托盘；取消只关框", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CLOSE_BEHAVIOR]: "ask" } });
    const { result } = renderHook(() => useMainWindowClose(true));
    fireHostClose();
    act(() => result.current.cancel());
    expect(result.current.dialogOpen).toBe(false);
    expect(invokeCommand).not.toHaveBeenCalled();

    fireHostClose();
    act(() => result.current.choose("tray", false));
    await waitFor(() =>
      expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_HIDE_TO_TRAY, expect.any(Object)),
    );
    expect(invokeCommand).not.toHaveBeenCalledWith(CMD.UI_PREF_SET, expect.anything());
  });
});
