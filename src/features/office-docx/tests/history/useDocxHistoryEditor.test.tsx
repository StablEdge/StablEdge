/**
 * 统一撤销栈的按键入口：Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 与原生 beforeinput 都被拦下并走同一套栈；
 * 普通输入框保留原生撤销；与接受 / 拒绝共用一把锁，连按不并发写盘。
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CMD } from "../../../../platform/commands";
import type { OfficeSaveResult } from "../../../office-save/officeSaveService";
import {
  DOCX_HISTORY_ENTRY,
  clearAllDocxHistory,
  pushDocxHistory,
} from "../../history/docxHistoryStore";
import {
  A,
  B,
  M0,
  M1,
  MB,
  PATH,
  beforeInput,
  captured,
  ctrl,
  depth,
  disk,
  fakeSession,
  mount,
  press,
} from "./__fixtures__/useDocxHistorySetup";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));

const saveOfficeDocument = vi.hoisted(() => vi.fn());
vi.mock("../../../office-save/officeSaveService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../office-save/officeSaveService")>()),
  saveOfficeDocument,
}));

beforeEach(() => {
  disk.bytes = B;
  captured.notice = null;
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_READ_AS_DATA_URL) return disk.bytes;
    throw new Error(`unexpected ${cmd}`);
  });
  saveOfficeDocument.mockImplementation(
    async (request: { dataUrl: string }, onWritten: (result: OfficeSaveResult) => void) => {
      disk.bytes = request.dataUrl;
      const result = { dataUrl: request.dataUrl, byteSize: 1, modifiedMs: 1 };
      onWritten(result);
      return result;
    },
  );
});

afterEach(() => {
  // 先卸载再清栈：否则清栈的通知会在 act 外触发仍挂着的编辑器重渲染。
  cleanup();
  clearAllDocxHistory();
  vi.clearAllMocks();
});

describe("useDocxHistory in the editor", () => {
  it("Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z inside a paragraph are intercepted and walk the unified stack", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.TEXT, base: A, before: M0, after: M1 });
    const session = fakeSession(A, M1, M0);
    const { outer, para } = mount(session);
    expect(await press(para, ctrl("z"))).toBe(false);
    await waitFor(() => expect(session.model).toBe(M0));
    expect(await press(para, ctrl("y"))).toBe(false);
    await waitFor(() => expect(session.model).toBe(M1));
    await press(para, ctrl("z"));
    await waitFor(() => expect(session.model).toBe(M0));
    expect(await press(para, ctrl("Z", { shiftKey: true }))).toBe(false);
    await waitFor(() => expect(session.model).toBe(M1));
    expect(outer).not.toHaveBeenCalled();
    expect(depth()).toEqual([1, 0]);
    expect(saveOfficeDocument).not.toHaveBeenCalled();
  });

  it("keeps native undo in input fields", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.TEXT, base: A, before: M0, after: M1 });
    const session = fakeSession(A, M1, M0);
    const { outer, field } = mount(session);
    expect(await press(field, ctrl("z"))).toBe(true);
    expect(await beforeInput(field, "historyUndo")).toBe(true);
    expect(outer).toHaveBeenCalledTimes(1);
    expect(session.model).toBe(M1);
    expect(depth()).toEqual([1, 0]);
  });

  it("cancels the browser's own historyUndo / historyRedo in a paragraph and routes them", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.TEXT, base: A, before: M0, after: M1 });
    const session = fakeSession(A, M1, M0);
    const { para } = mount(session);
    expect(await beforeInput(para, "historyUndo")).toBe(false);
    await waitFor(() => expect(session.model).toBe(M0));
    expect(await beforeInput(para, "historyRedo")).toBe(false);
    await waitFor(() => expect(session.model).toBe(M1));
    expect(await beforeInput(para, "insertText")).toBe(true);
  });

  it("undoing a review write puts the before bytes back verbatim (empty ChangeSet) and notifies", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.WRITE, label: "accept", before: A, after: B });
    const session = fakeSession(B, MB);
    const { para } = mount(session);
    await press(para, ctrl("z"));
    await waitFor(() => expect(session.baseDataUrl).toBe(A));
    expect(saveOfficeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        path: PATH,
        dataUrl: A,
        changeSet: expect.objectContaining({ ops: [] }),
      }),
      expect.any(Function),
    );
    expect(session.model).toBe(M0);
    await waitFor(() => expect(captured.notice).toBe("office.docx.history.undoneNotice"));
    expect(depth()).toEqual([0, 1]);
  });

  it("aborts on conflict with a notice and leaves the stack untouched", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.WRITE, label: "accept", before: A, after: B });
    disk.bytes = "data:application/docx;base64,WA==";
    const session = fakeSession(B, MB);
    const { para } = mount(session);
    await press(para, ctrl("z"));
    await waitFor(() => expect(captured.notice).toBe("office.docx.history.errorConflict"));
    expect(saveOfficeDocument).not.toHaveBeenCalled();
    expect(depth()).toEqual([1, 0]);
  });

  it("rapid presses share the review lock: a second press while writing is dropped", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.WRITE, label: "accept", before: A, after: B });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const plain = saveOfficeDocument.getMockImplementation();
    saveOfficeDocument.mockImplementationOnce(async (...args: unknown[]) => {
      await gate;
      return plain?.(...args);
    });
    const session = fakeSession(B, MB);
    const { para } = mount(session);
    await press(para, ctrl("z"));
    await waitFor(() => expect(saveOfficeDocument).toHaveBeenCalledTimes(1));
    expect(await press(para, ctrl("z"))).toBe(false);
    expect(await press(para, ctrl("y"))).toBe(false);
    await act(async () => release());
    await waitFor(() => expect(depth()).toEqual([0, 1]));
    expect(saveOfficeDocument).toHaveBeenCalledTimes(1);
  });

  it("swallows the shortcut but does nothing while a manual save is running", async () => {
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.TEXT, base: A, before: M0, after: M1 });
    const session = { ...fakeSession(A, M1, M0), saving: true };
    const { para } = mount(session);
    expect(await press(para, ctrl("z"))).toBe(false);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(depth()).toEqual([1, 0]);
  });
});
