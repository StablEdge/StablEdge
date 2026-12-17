import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useUiPreferences } from "../../stores/uiPreferencesStore";

const HANDLERS = [
  { token: "tok-wps", name: "WPS Office", icon: null, isDefault: true },
  { token: "tok-word", name: "Word", icon: null, isDefault: false },
];

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import { OpenWithTab } from "../settings/tabs/open-with/OpenWithTab";
import { HandlerPicker } from "./HandlerPicker";
import { openHandlerPicker, useHandlerPickerStore } from "./handlerPickerStore";
import { clearOpenHandlerCache } from "./openHandlers";
import { readOpenWithPrefs } from "./openWithPrefs";

function mockHost(listError?: unknown) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_LIST_EXTERNAL_EDITORS) return [];
    if (cmd === CMD.FS_LIST_OPEN_HANDLERS) {
      if (listError) throw listError;
      return HANDLERS;
    }
    if (cmd === CMD.FS_OPEN_WITH_DIALOG) return false;
    return undefined;
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  invokeCmd.mockReset();
  mockHost();
  clearOpenHandlerCache();
  useUiPreferences.setState({ values: {} });
  useHandlerPickerStore.setState({ request: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HandlerPicker", () => {
  it("opens the file with the picked app and can save it as the extension default", async () => {
    const user = userEvent.setup();
    render(<HandlerPicker />);
    act(() => openHandlerPicker({ mode: "open", path: "D:/p/a.docx" }));
    const wps = await screen.findByRole("option", { name: /WPS Office/ });
    expect(wps).toHaveTextContent("默认");
    await user.click(screen.getByRole("checkbox", { name: "设为 .docx 文件的默认打开方式" }));
    await user.click(screen.getByRole("option", { name: /Word/ }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_WITH_HANDLER, {
      path: "D:/p/a.docx",
      token: "tok-word",
    });
    expect(readOpenWithPrefs().exts).toEqual({ docx: "handler:tok-word" });
    expect(readOpenWithPrefs().handlerNames).toEqual({ "tok-word": "Word" });
    expect(useHandlerPickerStore.getState().request).toBeNull();
  });

  it("keeps the picker open when the system dialog is cancelled", async () => {
    const user = userEvent.setup();
    render(<HandlerPicker />);
    act(() => openHandlerPicker({ mode: "open", path: "D:/p/a.docx" }));
    await user.click(await screen.findByRole("button", { name: "在系统中选择…" }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_WITH_DIALOG, { path: "D:/p/a.docx" });
    expect(useHandlerPickerStore.getState().request).not.toBeNull();
  });

  it("explains that remote files cannot use local apps", async () => {
    mockHost(
      new CommandError({
        code: ERROR_CODE.SSH_LOCAL_ONLY_OPERATION,
        message: "x",
        retryable: false,
      }),
    );
    render(<HandlerPicker />);
    act(() => openHandlerPicker({ mode: "open", path: "/srv/a.docx" }));
    expect(
      await screen.findByText("远程文件不能用本机应用打开，请先下载到本机。"),
    ).toBeInTheDocument();
  });

  it("lets the settings page pick an app for an extension without opening anything", async () => {
    const user = userEvent.setup();
    render(
      <>
        <OpenWithTab />
        <HandlerPicker />
      </>,
    );
    await user.type(screen.getByRole("searchbox"), "docx");
    await user.click(screen.getByRole("button", { name: ".docx" }));
    await user.click(await screen.findByRole("option", { name: "选择其他应用…" }));
    expect(await screen.findByText("选择 .docx 文件的默认应用")).toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: /WPS Office/ }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_LIST_OPEN_HANDLERS, { path: "probe.docx" });
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_OPEN_WITH_HANDLER, expect.anything());
    expect(readOpenWithPrefs().exts).toEqual({ docx: "handler:tok-wps" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: ".docx" })).toHaveTextContent("WPS Office"),
    );
  });

  it("does not offer another app for scripts", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    await user.type(screen.getByRole("searchbox"), "ps1");
    await user.click(screen.getByRole("button", { name: ".ps1" }));
    const names = screen.getAllByRole("option").map((option) => option.textContent);
    expect(names).not.toContain("选择其他应用…");
  });
});
