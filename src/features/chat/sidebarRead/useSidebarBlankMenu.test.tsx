import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { useSidebarBlankMenu } from "./useSidebarBlankMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const VISIBLE = [{ id: "t1" }, { id: "t2" }];

function Harness() {
  const blank = useSidebarBlankMenu(VISIBLE);
  return (
    <>
      <div data-testid="scroll" onContextMenu={blank.onContextMenu}>
        <input data-testid="field" />
      </div>
      {blank.menu}
    </>
  );
}

beforeEach(() => {
  useChatStore.setState({ completedUnreadThreadIds: [], interruptedThreadIds: [] });
});

describe("侧栏空白处右键「全部标为已读」", () => {
  it("清掉侧栏里看得到的对话的蓝点与红点，看不到的（已归档隐藏）不动", async () => {
    useChatStore.setState({
      completedUnreadThreadIds: ["t1", "hidden"],
      interruptedThreadIds: ["t2"],
    });
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("scroll"), { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.markAllRead" }));
    await waitFor(() => {
      expect(useChatStore.getState().completedUnreadThreadIds).toEqual(["hidden"]);
      expect(useChatStore.getState().interruptedThreadIds).toEqual([]);
    });
  });

  it("没有未读时置灰并说明", () => {
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("scroll"), { clientX: 20, clientY: 20 });
    const item = screen.getByRole("menuitem", { name: "sidebar.markAllRead" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("title")).toBe("sidebar.markAllReadNone");
  });

  it("输入框里保留原生右键菜单", () => {
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("field"), { clientX: 20, clientY: 20 });
    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});
