import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useSystemReminderStore } from "../system-reminders";
import { OPEN_WITH_TOAST_ID_PREFIX, PREF_KEY_OPEN_WITH } from "./openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "./openWithPrefs";
import type { OpenWithPrefs } from "./openWithTypes";

const invokeCmd = vi.hoisted(() => vi.fn());
const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const paneState = vi.hoisted(() => ({ editor: true }));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../chat-peek/openFromChat", () => ({ openChatFile }));
vi.mock("../chat-workspace/chatPaneVisibility", () => ({
  readChatPaneVisibility: () => ({ editor: paneState.editor }),
}));

import { openWith, registerMediaViewerOpener, runOpenAction } from "./openWith";

function commandError(code: string) {
  return new CommandError({ code, message: code, retryable: false });
}

function setPrefs(patch: Partial<OpenWithPrefs>) {
  useUiPreferences.setState({
    values: { [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), ...patch }) },
  });
}

function reminders() {
  return useSystemReminderStore.getState().reminders;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset().mockResolvedValue(undefined);
  openChatFile.mockClear();
  paneState.editor = true;
  useUiPreferences.setState({ values: {} });
  useSystemReminderStore.setState({ reminders: [] });
});

describe("openWith", () => {
  it("opens in-app by default and forces the editor on Ctrl-click", async () => {
    await expect(openWith({ path: "D:/a.docx", source: "chatPath" })).resolves.toEqual({
      kind: "app",
    });
    expect(openChatFile).toHaveBeenLastCalledWith("D:/a.docx", { range: undefined, direct: false });
    setPrefs({ exts: { docx: "system" } });
    await openWith({ path: "D:/a.docx", source: "chatPath", direct: true });
    expect(openChatFile).toHaveBeenLastCalledWith("D:/a.docx", { range: undefined, direct: true });
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("follows the saved preference", async () => {
    setPrefs({ exts: { docx: "system", xlsx: "external:excel" } });
    await openWith({ path: "D:/a.docx", source: "git" });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: "D:/a.docx" });
    await openWith({ path: "D:/a.xlsx", source: "toolCard" }, { line: 3 });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, {
      editorId: "excel",
      path: "D:/a.xlsx",
      line: 3,
    });
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("opens folders with the system file manager", async () => {
    await openWith({ path: "D:/proj", source: "chatPath", isDirectory: true });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: "D:/proj" });
  });

  it("hands chooser and lightbox back to the caller", async () => {
    const onChooser = vi.fn();
    const onLightbox = vi.fn();
    paneState.editor = false;
    await openWith({ path: "D:/a.md", source: "fileTree" }, { onChooser });
    expect(onChooser).toHaveBeenCalledTimes(1);
    await openWith({ path: "D:/a.png", source: "imageLightbox" }, { onLightbox });
    expect(onLightbox).toHaveBeenCalledTimes(1);
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("shows a toast that reveals the file when the host blocks an executable", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_OPEN_PATH) throw commandError(ERROR_CODE.FS_OPEN_EXECUTABLE_BLOCKED);
    });
    await runOpenAction("D:/x/setup.exe", { kind: "system" });
    const [toast] = reminders();
    expect(toast.id).toBe(`${OPEN_WITH_TOAST_ID_PREFIX}blocked:D:/x/setup.exe`);
    expect(toast.title).toContain("setup.exe");
    toast.action?.();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, { path: "D:/x/setup.exe" });
  });

  it("falls back in-app for remote paths, or asks to download when that is impossible", async () => {
    invokeCmd.mockRejectedValue(commandError(ERROR_CODE.SSH_LOCAL_ONLY_OPERATION));
    await runOpenAction("/srv/a.docx", { kind: "system" });
    expect(openChatFile).toHaveBeenCalledWith("/srv/a.docx", { range: undefined });
    await runOpenAction("/srv/a.zip", { kind: "system" });
    expect(reminders().map((r) => r.id)).toEqual([`${OPEN_WITH_TOAST_ID_PREFIX}remote:/srv/a.zip`]);
    await openWith({ path: "/srv/b.zip", source: "fileTree", remote: true });
    expect(reminders()).toHaveLength(2);
  });

  it("falls back to the system app with a toast when an external app fails", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_OPEN_IN_EXTERNAL_EDITOR) throw new Error("not installed");
    });
    await runOpenAction("D:/a.xlsx", { kind: "external", editorId: "excel" });
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.FS_OPEN_PATH, { path: "D:/a.xlsx" });
    expect(reminders()[0].id).toBe(`${OPEN_WITH_TOAST_ID_PREFIX}fallback:D:/a.xlsx`);
  });

  it("opens a chosen app by its host-issued token", async () => {
    await runOpenAction("D:/a.pdf", { kind: "handler", token: "tok" });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_WITH_HANDLER, {
      path: "D:/a.pdf",
      token: "tok",
    });
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(reminders()).toHaveLength(0);
  });

  it("falls back to the system app when the host rejects a stale or forged token", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_OPEN_WITH_HANDLER) {
        throw commandError(ERROR_CODE.FS_OPEN_HANDLER_UNAVAILABLE);
      }
    });
    setPrefs({ exts: { pdf: "handler:forged" } });
    await expect(openWith({ path: "D:/a.pdf", source: "chatPath" })).resolves.toEqual({
      kind: "handler",
      token: "forged",
    });
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.FS_OPEN_PATH, { path: "D:/a.pdf" });
    const [toast] = reminders();
    expect(toast.id).toBe(`${OPEN_WITH_TOAST_ID_PREFIX}fallback:D:/a.pdf`);
    expect(toast.title).toContain("a.pdf");
  });

  it("keeps the executable block for chosen apps instead of falling back", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_OPEN_WITH_HANDLER) {
        throw commandError(ERROR_CODE.FS_OPEN_EXECUTABLE_BLOCKED);
      }
    });
    await runOpenAction("D:/x/run.exe", { kind: "handler", token: "tok" });
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_OPEN_PATH, expect.anything());
    expect(reminders()[0].id).toBe(`${OPEN_WITH_TOAST_ID_PREFIX}blocked:D:/x/run.exe`);
  });

  it("opens the same docx identically from the file tree, chat and the change bar", async () => {
    const sources = ["fileTree", "chatPath", "editChanges"] as const;
    for (const source of sources) {
      await expect(openWith({ path: "D:/p/a.docx", source })).resolves.toEqual({ kind: "app" });
    }
    expect(openChatFile).toHaveBeenCalledTimes(sources.length);
    setPrefs({ categories: { office: "external:word" } });
    for (const source of sources) {
      await expect(openWith({ path: "D:/p/a.docx", source })).resolves.toEqual({
        kind: "external",
        editorId: "word",
      });
    }
    expect(invokeCmd).toHaveBeenCalledTimes(sources.length);
  });

  it("hands videos to the media viewer, or to the system when none is mounted", async () => {
    const onMediaViewer = vi.fn();
    await openWith({ path: "D:/a.mp4", source: "chatPath" }, { onMediaViewer });
    expect(onMediaViewer).toHaveBeenCalledTimes(1);
    const opener = vi.fn();
    const unregister = registerMediaViewerOpener(opener);
    await runOpenAction("D:/b.mp4", { kind: "mediaViewer" });
    expect(opener).toHaveBeenCalledWith("D:/b.mp4");
    unregister();
    await runOpenAction("D:/c.mp4", { kind: "mediaViewer" });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: "D:/c.mp4" });
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("rethrows unexpected system errors", async () => {
    invokeCmd.mockRejectedValue(commandError("FS_NOT_FOUND"));
    await expect(runOpenAction("D:/a.doc", { kind: "system" })).rejects.toThrow();
  });
});
