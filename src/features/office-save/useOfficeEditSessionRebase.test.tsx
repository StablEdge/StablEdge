/**
 * 编辑会话给「立即写入」用的口子：save 的结果、保存后按磁盘重新解析、rebase 换基线。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab } from "../../stores/editorTabs";
import { OFFICE_DOC_KIND } from "./constants";
import { clearAllOfficeDrafts, hasOfficeDraft } from "./officeDraftStore";
import { useOfficeEditSession } from "./useOfficeEditSession";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

interface Doc {
  text: string;
}

const PATH = "C:/w/rebase.docx";
const OLD_URL = "data:old";
const NEW_URL = "data:new";
const REBASED_URL = "data:rebased";

const load = vi.fn(async (url: string) => ({ text: url === OLD_URL ? "a" : `parsed:${url}` }));
const buildChangeSet = (original: Doc, model: Doc) => ({
  doc_kind: "docx",
  ops:
    original.text === model.text
      ? []
      : [{ kind: "docx_replace_paragraph_text", paragraph_id: "p1", text: model.text }],
});

/** 与生产一致：data URL 取自标签（保存后标签会更新成磁盘新内容）。 */
function useSession(
  reloadAfterSave?: () => boolean,
  onBaseline?: (url: string, original: Doc) => void,
) {
  const dataUrl = useEditorStore((s) => {
    const tab = s.tabs.find((t) => isFileTab(t) && t.path === PATH);
    return tab && isFileTab(tab) ? tab.dataUrl : null;
  });
  return useOfficeEditSession<Doc>({
    path: PATH,
    kind: OFFICE_DOC_KIND.DOCX,
    dataUrl,
    load,
    clone: (m) => ({ ...m }),
    buildChangeSet: buildChangeSet as never,
    noBinaryMessage: "no binary",
    reloadAfterSave,
    onBaseline,
  });
}

function dirty(): boolean {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === PATH);
  return !!tab && isFileTab(tab) && tab.dirty;
}

function hostSavesTo(url: string) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_READ_AS_DATA_URL) return url;
    if (cmd === CMD.FS_STAT) return { size: 9, modified_ms: 5 };
    return { success: true, path: PATH, byte_size: 9 };
  });
}

async function editedSession(reloadAfterSave?: () => boolean) {
  const hook = renderHook(() => useSession(reloadAfterSave));
  await waitFor(() => expect(hook.result.current.model).not.toBeNull());
  act(() => hook.result.current.setModel({ text: "b" }));
  await waitFor(() => expect(dirty()).toBe(true));
  return hook;
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  load.mockClear();
  clearAllOfficeDrafts();
  const tab = { ...newFileTab(PATH), fileKind: "office" as const, dataUrl: OLD_URL };
  useEditorStore.setState({ tabs: [tab], activeKey: PATH });
});

describe("useOfficeEditSession — immediate-write hooks", () => {
  it("save returns ok with null result when nothing changed", async () => {
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.model).not.toBeNull());
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.save();
    });
    expect(outcome).toEqual({ ok: true, result: null });
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("save returns the written result and moves the baseline to the new bytes", async () => {
    hostSavesTo(NEW_URL);
    const { result } = await editedSession();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.save();
    });
    expect(outcome).toEqual({
      ok: true,
      result: { dataUrl: NEW_URL, byteSize: 9, modifiedMs: 5 },
    });
    expect(result.current.baseDataUrl).toBe(NEW_URL);
    expect(result.current.dirty).toBe(false);
    expect(result.current.model?.text).toBe("b");
  });

  it("save failure returns ok:false with the readable reason (callers abort on it)", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    const { result } = await editedSession();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.save();
    });
    expect(outcome).toEqual({ ok: false, error: "disk full" });
    expect(result.current.baseDataUrl).toBe(OLD_URL);
    expect(dirty()).toBe(true);
  });

  it("reloadAfterSave=true reparses the written bytes and replaces the model", async () => {
    hostSavesTo(NEW_URL);
    const reload = vi.fn(() => true);
    const { result } = await editedSession(reload);
    load.mockClear();
    await act(async () => {
      await result.current.save();
    });
    expect(reload).toHaveBeenCalledTimes(1);
    // 保存前的模型作 hint：docx 据此沿用块的稳定 key。
    expect(load).toHaveBeenCalledWith(NEW_URL, { text: "b" });
    expect(result.current.model?.text).toBe(`parsed:${NEW_URL}`);
    expect(result.current.original?.text).toBe(`parsed:${NEW_URL}`);
    expect(result.current.dirty).toBe(false);
  });

  it("rebase(url, parsed) replaces original and model and drops local edits", async () => {
    const { result } = await editedSession();
    act(() => result.current.rebase(REBASED_URL, { text: "from disk" }));
    expect(result.current.baseDataUrl).toBe(REBASED_URL);
    expect(result.current.original?.text).toBe("from disk");
    expect(result.current.model?.text).toBe("from disk");
    expect(result.current.model).not.toBe(result.current.original);
    await waitFor(() => expect(dirty()).toBe(false));
    expect(hasOfficeDraft(PATH)).toBe(false);
  });

  it("rebase(url) only swaps the byte baseline and keeps pending edits dirty", async () => {
    const { result } = await editedSession();
    act(() => result.current.rebase(REBASED_URL));
    expect(result.current.baseDataUrl).toBe(REBASED_URL);
    expect(result.current.model?.text).toBe("b");
    expect(result.current.dirty).toBe(true);

    hostSavesTo(NEW_URL);
    await act(async () => {
      await result.current.save();
    });
    expect(invokeCmd.mock.calls[0]).toEqual([
      CMD.OFFICE_SAVE_DOCX,
      expect.objectContaining({ request: expect.objectContaining({ data_url: REBASED_URL }) }),
    ]);
  });

  it("onBaseline reports every byte baseline with its original (load, save, rebase)", async () => {
    const onBaseline = vi.fn();
    hostSavesTo(NEW_URL);
    // data URL 取自标签：保存后标签更新到新字节，不会按旧 URL 重新加载。
    const { result } = renderHook(() => useSession(undefined, onBaseline));
    await waitFor(() => expect(result.current.model).not.toBeNull());
    expect(onBaseline).toHaveBeenLastCalledWith(OLD_URL, { text: "a" });
    act(() => result.current.setModel({ text: "b" }));
    await waitFor(() => expect(dirty()).toBe(true));
    await act(async () => {
      await result.current.save();
    });
    expect(onBaseline).toHaveBeenLastCalledWith(NEW_URL, { text: "b" });
    expect(result.current.baseDataUrl).toBe(NEW_URL);
    act(() => result.current.rebase(REBASED_URL));
    expect(onBaseline).toHaveBeenLastCalledWith(REBASED_URL, { text: "b" });
    act(() => result.current.rebase(OLD_URL, { text: "from disk" }));
    expect(onBaseline).toHaveBeenLastCalledWith(OLD_URL, { text: "from disk" });
  });

  it("noteWritten makes the tab update to the written bytes skip a full reparse", async () => {
    const { result, rerender } = renderHook(({ url }) => useOfficeEditSessionFor(url), {
      initialProps: { url: OLD_URL },
    });
    await waitFor(() => expect(result.current.model).not.toBeNull());
    load.mockClear();
    act(() => result.current.noteWritten({ dataUrl: NEW_URL, byteSize: 1, modifiedMs: null }));
    rerender({ url: NEW_URL });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(load).not.toHaveBeenCalled();
  });
});

function useOfficeEditSessionFor(dataUrl: string) {
  return useOfficeEditSession<Doc>({
    path: PATH,
    kind: OFFICE_DOC_KIND.DOCX,
    dataUrl,
    load,
    clone: (m) => ({ ...m }),
    buildChangeSet: buildChangeSet as never,
    noBinaryMessage: "no binary",
  });
}
