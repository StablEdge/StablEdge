import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../entities/chat/types";
import { useThreadRenameStore } from "./workspaceSidebar/useThreadRename";
import { SidebarThreadItem } from "./SidebarThreadItem";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const THREAD: Thread = { id: "thread-r", title: "旧标题", createdAt: 1, updatedAt: 1 };

/** 模拟外层包装结构变化（如普通行变成主对话行）：外层多包一层，行组件被重挂载。 */
function Row({
  wrapped,
  onRename,
}: {
  wrapped: boolean;
  onRename: (id: string, t: string) => void;
}) {
  const item = (
    <SidebarThreadItem
      thread={THREAD}
      isActive={false}
      onSwitch={vi.fn()}
      onDelete={vi.fn()}
      onRename={onRename}
      onTogglePin={vi.fn()}
    />
  );
  return wrapped ? <div data-testid="wrapper">{item}</div> : item;
}

async function startRename() {
  fireEvent.contextMenu(screen.getByTestId("sidebar-thread-item"), { clientX: 10, clientY: 20 });
  fireEvent.click(screen.getByRole("menuitem", { name: "thread.rename" }));
  return (await screen.findByDisplayValue("旧标题")) as HTMLInputElement;
}

/** 失焦后的判断在微任务里做，等它跑完。 */
const flush = () => act(async () => Promise.resolve());

afterEach(() => {
  vi.restoreAllMocks();
  useThreadRenameStore.setState({ editingId: null, draft: "" });
});

describe("SidebarThreadItem 改名不闪退（0036）", () => {
  it("行被重挂载（外层结构变化）时编辑态与已输入内容都还在", async () => {
    const onRename = vi.fn();
    const { rerender } = render(<Row wrapped={false} onRename={onRename} />);
    fireEvent.change(await startRename(), { target: { value: "新标题" } });

    rerender(<Row wrapped onRename={onRename} />);
    await flush();

    const input = screen.getByDisplayValue("新标题");
    expect(screen.getByTestId("wrapper")).toContainElement(input);
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.submit(input.closest("form")!);
    expect(onRename).toHaveBeenCalledWith("thread-r", "新标题");
  });

  it("页面整体失焦（切窗口 / 原生子视图抢焦点）不提交；焦点真的移到别处才提交", async () => {
    const onRename = vi.fn();
    render(<Row wrapped={false} onRename={onRename} />);
    const input = await startRename();
    fireEvent.change(input, { target: { value: "新标题" } });

    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.blur(input);
    await flush();
    expect(screen.getByDisplayValue("新标题")).toBe(input);
    expect(onRename).not.toHaveBeenCalled();

    hasFocus.mockReturnValue(true);
    const other = document.createElement("button");
    document.body.appendChild(other);
    other.focus();
    fireEvent.blur(input);
    await flush();
    expect(onRename).toHaveBeenCalledWith("thread-r", "新标题");
    expect(screen.queryByDisplayValue("新标题")).toBeNull();
    other.remove();
  });

  it("Esc 取消后即使随后又收到失焦也不改名", async () => {
    const onRename = vi.fn();
    render(<Row wrapped={false} onRename={onRename} />);
    const input = await startRename();
    fireEvent.change(input, { target: { value: "不要" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    await flush();
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText("旧标题")).toBeTruthy();
  });

  it("编辑中的行被彻底卸掉时按已输入内容提交，不留悬空编辑态", async () => {
    const onRename = vi.fn();
    const { unmount } = render(<Row wrapped={false} onRename={onRename} />);
    fireEvent.change(await startRename(), { target: { value: "新标题" } });
    unmount();
    await flush();
    expect(onRename).toHaveBeenCalledWith("thread-r", "新标题");
    expect(useThreadRenameStore.getState().editingId).toBeNull();
  });
});
