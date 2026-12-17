/**
 * 编辑会话：未保存标记、切标签草稿恢复、Ctrl/Cmd+S 与保存后的状态。
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab } from "../../stores/editorTabs";
import { OFFICE_DOC_KIND } from "./constants";
import { clearAllOfficeDrafts, hasOfficeDraft, peekOfficeDraft } from "./officeDraftStore";
import { useOfficeEditSession } from "./useOfficeEditSession";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

interface Doc {
  text: string;
}

const PATH = "C:/w/report.docx";
const OLD_URL = "data:old";
const NEW_URL = "data:new";

const load = vi.fn(async () => ({ text: "a" }));
const buildChangeSet = (original: Doc, model: Doc) => ({
  doc_kind: "docx",
  ops:
    original.text === model.text
      ? []
      : [{ kind: "docx_replace_paragraph_text", paragraph_id: "p1", text: model.text }],
});

function useSession(dataUrl: string | null) {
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

function dirty(): boolean {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === PATH);
  return !!tab && isFileTab(tab) && tab.dirty;
}

/** 与生产一致：data URL 取自标签（保存后标签会更新成磁盘新内容）。 */
function Harness() {
  const dataUrl = useEditorStore((s) => {
    const tab = s.tabs.find((t) => isFileTab(t) && t.path === PATH);
    return tab && isFileTab(tab) ? tab.dataUrl : null;
  });
  const session = useSession(dataUrl);
  return (
    <div {...session.containerProps}>
      <span data-testid="text">{session.model?.text ?? "loading"}</span>
      <button type="button" onClick={() => session.setModel({ text: "b" })}>
        edit
      </button>
      <span data-testid="error">{session.saveError}</span>
    </div>
  );
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  load.mockClear();
  clearAllOfficeDrafts();
  const tab = { ...newFileTab(PATH), fileKind: "office" as const, dataUrl: OLD_URL };
  useEditorStore.setState({ tabs: [tab], activeKey: PATH });
});

describe("useOfficeEditSession", () => {
  it("改动置未保存并存草稿；卸载不清未保存；重新挂载从草稿恢复而不重新解析", async () => {
    const first = render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("text").textContent).toBe("a"));
    fireEvent.click(screen.getByText("edit"));
    await waitFor(() => expect(dirty()).toBe(true));
    expect(peekOfficeDraft(PATH)?.changeSet.ops).toHaveLength(1);

    first.unmount();
    expect(dirty()).toBe(true);
    expect(hasOfficeDraft(PATH)).toBe(true);

    load.mockClear();
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("text").textContent).toBe("b"));
    expect(load).not.toHaveBeenCalled();
  });

  it("改回原样时清未保存与草稿", async () => {
    const { result } = renderHook(() => useSession(OLD_URL));
    await waitFor(() => expect(result.current.model).not.toBeNull());
    act(() => result.current.setModel({ text: "b" }));
    await waitFor(() => expect(dirty()).toBe(true));
    act(() => result.current.setModel({ text: "a" }));
    await waitFor(() => expect(dirty()).toBe(false));
    expect(hasOfficeDraft(PATH)).toBe(false);
  });

  it("编辑器内 Ctrl+S 保存（阻止默认行为）：调 office_save_docx，成功后清未保存且不重新解析", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_READ_AS_DATA_URL) return NEW_URL;
      if (cmd === CMD.FS_STAT) return { size: 9, modified_ms: 5 };
      return { success: true, path: PATH, byte_size: 9 };
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("text").textContent).toBe("a"));
    fireEvent.click(screen.getByText("edit"));
    await waitFor(() => expect(dirty()).toBe(true));
    load.mockClear();

    const event = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      screen.getByText("edit").dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(dirty()).toBe(false));
    expect(invokeCmd.mock.calls[0]).toEqual([
      CMD.OFFICE_SAVE_DOCX,
      expect.objectContaining({ request: expect.objectContaining({ data_url: OLD_URL }) }),
    ]);
    expect(hasOfficeDraft(PATH)).toBe(false);
    expect(screen.getByTestId("text").textContent).toBe("b");
    expect(load).not.toHaveBeenCalled();
  });

  it("没有改动时 Ctrl+S 不调保存命令；Shift+Ctrl+S 不拦截", async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("text").textContent).toBe("a"));
    const plain = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    const shifted = new KeyboardEvent("keydown", {
      key: "S",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      screen.getByText("edit").dispatchEvent(plain);
      screen.getByText("edit").dispatchEvent(shifted);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(shifted.defaultPrevented).toBe(false);
  });

  it("保存失败显示原因并保持未保存", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    const { result } = renderHook(() => useSession(OLD_URL));
    await waitFor(() => expect(result.current.model).not.toBeNull());
    act(() => result.current.setModel({ text: "b" }));
    await waitFor(() => expect(dirty()).toBe(true));
    await act(() => result.current.save());
    expect(result.current.saveError).toBe("disk full");
    expect(dirty()).toBe(true);
    expect(hasOfficeDraft(PATH)).toBe(true);
  });

  it("磁盘内容变了（恢复版本 / 外部重载）时丢草稿、按新内容重新解析", async () => {
    const { result, rerender } = renderHook(({ url }) => useSession(url), {
      initialProps: { url: OLD_URL },
    });
    await waitFor(() => expect(result.current.model).not.toBeNull());
    act(() => result.current.setModel({ text: "b" }));
    await waitFor(() => expect(hasOfficeDraft(PATH)).toBe(true));
    load.mockClear();
    rerender({ url: NEW_URL });
    await waitFor(() => expect(result.current.model?.text).toBe("a"));
    expect(load).toHaveBeenCalledWith(NEW_URL);
  });
});
