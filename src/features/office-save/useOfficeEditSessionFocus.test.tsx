/**
 * 编辑会话保存后的焦点：失焦提交完把焦点还给编辑器，后面的快捷键才收得到按键。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab } from "../../stores/editorTabs";
import { OFFICE_DOC_KIND } from "./constants";
import { clearAllOfficeDrafts } from "./officeDraftStore";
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

function dirty(): boolean {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === PATH);
  return !!tab && isFileTab(tab) && tab.dirty;
}

/** 根节点不可聚焦（PPTX 的写法）：落脚点是里面第一个可聚焦的容器。 */
function Harness() {
  const dataUrl = useEditorStore((s) => {
    const tab = s.tabs.find((t) => isFileTab(t) && t.path === PATH);
    return tab && isFileTab(tab) ? tab.dataUrl : null;
  });
  const session = useOfficeEditSession<Doc>({
    path: PATH,
    kind: OFFICE_DOC_KIND.DOCX,
    dataUrl,
    load,
    clone: (m) => ({ ...m }),
    buildChangeSet: buildChangeSet as never,
    noBinaryMessage: "no binary",
  });
  return (
    <>
      <div {...session.containerProps}>
        <span data-testid="text">{session.model?.text ?? "loading"}</span>
        <button type="button" onClick={() => void session.save()}>
          save
        </button>
        <textarea data-testid="note" />
        <div data-testid="home" tabIndex={0}>
          <div data-testid="para" tabIndex={0} onBlur={() => session.setModel({ text: "b" })} />
        </div>
      </div>
      <button type="button" onClick={() => void session.save()}>
        save-outside
      </button>
    </>
  );
}

function pressSave(target: HTMLElement): void {
  fireEvent.keyDown(target, { key: "s", ctrlKey: true });
}

async function mountLoaded(): Promise<void> {
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("text").textContent).toBe("a"));
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_READ_AS_DATA_URL) return NEW_URL;
    if (cmd === CMD.FS_STAT) return { size: 9, modified_ms: 5 };
    return { success: true, path: PATH, byte_size: 9 };
  });
  load.mockClear();
  clearAllOfficeDrafts();
  const tab = { ...newFileTab(PATH), fileKind: "office" as const, dataUrl: OLD_URL };
  useEditorStore.setState({ tabs: [tab], activeKey: PATH });
});

describe("useOfficeEditSession 保存后的焦点", () => {
  it("在段落里按 Ctrl+S：失焦提交的改动被保存，焦点落到编辑器的落脚点", async () => {
    await mountLoaded();
    const para = screen.getByTestId("para");
    act(() => para.focus());
    pressSave(para);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    await waitFor(() => expect(dirty()).toBe(false));
    expect(screen.getByTestId("text").textContent).toBe("b");
    expect(document.activeElement).toBe(screen.getByTestId("home"));
  });

  it("点保存按钮：焦点不留在按钮上，也不掉到页面上", async () => {
    await mountLoaded();
    const para = screen.getByTestId("para");
    act(() => para.focus());
    const button = screen.getByText("save");
    act(() => button.focus());
    await waitFor(() => expect(dirty()).toBe(true));
    fireEvent.click(button);
    await waitFor(() => expect(dirty()).toBe(false));
    expect(document.activeElement).toBe(screen.getByTestId("home"));
  });

  it("在输入框里按 Ctrl+S：焦点回到同一个输入框", async () => {
    await mountLoaded();
    const note = screen.getByTestId("note");
    act(() => note.focus());
    pressSave(note);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    expect(document.activeElement).toBe(note);
  });

  it("没有改动时按 Ctrl+S 也把焦点还回来（不调保存命令）", async () => {
    await mountLoaded();
    const button = screen.getByText("save");
    act(() => button.focus());
    pressSave(button);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByTestId("home"));
  });

  it("保存失败也把焦点还回来", async () => {
    invokeCmd.mockRejectedValue(new Error("disk full"));
    await mountLoaded();
    const para = screen.getByTestId("para");
    act(() => para.focus());
    pressSave(para);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    expect(dirty()).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("home"));
  });

  it("从编辑器外面触发保存：不把焦点抢进编辑器", async () => {
    await mountLoaded();
    const outside = screen.getByText("save-outside");
    act(() => outside.focus());
    fireEvent.click(outside);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
    expect(document.activeElement).toBe(outside);
  });
});
