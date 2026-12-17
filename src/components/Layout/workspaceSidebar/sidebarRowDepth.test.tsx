import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { SIDEBAR_SLAVE_INDENT_CLASS } from "../../../features/chat/master-slave/constants";
import { FORK_KIDS_CLASS, LOAD_MORE_CLASS } from "../../../features/chat/sidebarForks/constants";
import { useForkExpandStore } from "../../../features/chat/sidebarForks/forkExpandStore";
import { ForkGroupRow } from "../../../features/chat/sidebarForks/ForkGroupRow";
import { SidebarThreadItem } from "../SidebarThreadItem";
import { SIDEBAR_DRAWER_HEADER_CLASS, SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS } from "./constants";
import { SIDEBAR_ROW_SPACING } from "./rowGeometry";
import { SidebarFolderGroup } from "./SidebarFolderGroup";
import {
  childRowDepth,
  SIDEBAR_ICON_CENTER_LEFT_CLASS,
  SIDEBAR_LIST_DEFAULT_DEPTH,
  SIDEBAR_NESTED_RAIL_CLASS,
  SIDEBAR_NESTED_RAIL_LINE_CLASS,
  SIDEBAR_ROW_INDENT_CLASS,
  SIDEBAR_ROW_TEXT_INSET_CLASS,
  SidebarRowDepthContext,
  sidebarThreadTitleClass,
} from "./sidebarRowDepth";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const handlers = { onSwitch: vi.fn(), onDelete: vi.fn(), onRename: vi.fn(), onTogglePin: vi.fn() };
const rowProps = { activeThreadId: null, ...handlers };
const PARENT: Thread = { id: "p", title: "原对话", createdAt: 0, updatedAt: 1 };
const KID: Thread = {
  id: "k",
  title: "分叉",
  createdAt: 0,
  updatedAt: 2,
  forkedFrom: { threadId: "p", anchorTurnId: "t", forkedAt: 2 },
};

describe("层级缩进映射表", () => {
  it("depth 0/1/2 各对应一档缩进，步长 = pad + 图标格", () => {
    expect(SIDEBAR_ROW_INDENT_CLASS).toEqual({
      0: "pl-3",
      1: "pl-sidebar-indent-1",
      2: "pl-sidebar-indent-2",
    });
    expect(SIDEBAR_ROW_SPACING["sidebar-indent-1"]).toBe("calc(0.75rem * 2 + 18px)");
    expect(SIDEBAR_ROW_SPACING["sidebar-indent-2"]).toBe("calc(0.75rem * 3 + 36px)");
    expect(SIDEBAR_ROW_SPACING["sidebar-indent-3"]).toBe("calc(0.75rem * 4 + 54px)");
    // 子行（+1 级）：竖线在父行图标中线，子行图标格起点 = 父行文字起点。
    expect(SIDEBAR_NESTED_RAIL_CLASS).toEqual({
      0: "ml-sidebar-fork-rail",
      1: "ml-sidebar-rail-1",
      2: "ml-sidebar-rail-2",
    });
    expect(SIDEBAR_ICON_CENTER_LEFT_CLASS[1]).toBe("left-sidebar-rail-1");
    expect(SIDEBAR_ROW_SPACING["sidebar-rail-1"]).toBe("calc(0.75rem * 2 + 27px)");
    expect(SIDEBAR_ROW_SPACING["sidebar-rail-2"]).toBe("calc(0.75rem * 3 + 45px)");
    expect(sidebarThreadTitleClass(2, true)).toContain("pl-sidebar-fork-kid");
    expect(sidebarThreadTitleClass(2, false)).toContain("pl-sidebar-indent-2");
    // 加载更多不再固定 pl-3，改由 depth 取缩进。
    expect(LOAD_MORE_CLASS).not.toMatch(/\bpl-3\b/);
    // 列表默认比抽屉头低一级，分组里再低一级，最深停在 2。
    expect(SIDEBAR_LIST_DEFAULT_DEPTH).toBe(1);
    expect(childRowDepth(0)).toBe(1);
    expect(childRowDepth(1)).toBe(2);
    expect(childRowDepth(2)).toBe(2);
  });
});

describe("无图标行与同层图标左缘对齐（用户 11-08 16:09）", () => {
  const DEPTHS = [0, 1, 2] as const;
  const BOT: Thread = {
    ...PARENT,
    id: "b",
    title: "子任务",
    forkedFrom: { threadId: "p", anchorTurnId: "t", forkedAt: 1, subagentThreadId: "s" },
  };

  it("空状态 / 保留提示的文字起点类 = 同 depth 带图标行的图标格起点类", () => {
    for (const depth of DEPTHS) {
      expect(SIDEBAR_ROW_TEXT_INSET_CLASS[depth]).toBe(SIDEBAR_ROW_INDENT_CLASS[depth]);
    }
    expect(SIDEBAR_ROW_TEXT_INSET_CLASS).toEqual({
      0: "pl-3",
      1: "pl-sidebar-indent-1",
      2: "pl-sidebar-indent-2",
    });
  });

  it("同一 depth 下：无图标对话不占图标格、文字紧贴左内边距；带图标对话的图标格紧贴同一左内边距", () => {
    for (const depth of DEPTHS) {
      const { unmount } = render(
        <SidebarRowDepthContext.Provider value={depth}>
          <SidebarThreadItem thread={PARENT} isActive={false} {...handlers} />
          <SidebarThreadItem thread={BOT} isActive={false} {...handlers} />
        </SidebarRowDepthContext.Provider>,
      );
      const plainButton = screen.getByText("原对话").closest("button")!;
      const iconButton = screen.getByText("子任务").closest("button")!;
      const indent = SIDEBAR_ROW_INDENT_CLASS[depth];
      expect(plainButton).toHaveClass(indent);
      expect(iconButton).toHaveClass(indent);
      expect(plainButton.className).toBe(iconButton.className);
      expect(within(plainButton).queryByTestId("sidebar-thread-icon-slot")).toBeNull();
      // 无图标行：标题是容器里的第一个元素；有图标行：图标格是第一个元素。
      expect(plainButton.firstElementChild?.firstElementChild).toHaveTextContent("原对话");
      expect(iconButton.firstElementChild?.firstElementChild).toHaveAttribute(
        "data-testid",
        "sidebar-thread-icon-slot",
      );
      unmount();
    }
  });
});

describe("对话行读 depth", () => {
  it("没有 Provider 时在 depth 1；Provider 给 2 时缩两级；选中态仍走状态类", () => {
    const { unmount } = render(
      <SidebarThreadItem thread={PARENT} isActive={false} {...handlers} />,
    );
    expect(screen.getByText("原对话").closest("button")).toHaveClass("pl-sidebar-indent-1");
    unmount();
    render(
      <SidebarRowDepthContext.Provider value={2}>
        <SidebarThreadItem thread={PARENT} isActive {...handlers} />
      </SidebarRowDepthContext.Provider>,
    );
    expect(screen.getByText("原对话").closest("button")).toHaveClass("pl-sidebar-indent-2");
    expect(screen.getByTestId("sidebar-thread-item")).toHaveClass("bg-surface-active");
  });
});

describe("分组行与项目行共用几何", () => {
  function renderGroup() {
    render(
      <SidebarFolderGroup
        workspaceUuid="ws"
        folder={{ id: "f", name: "V11分组", icon: "folder", color: "neutral", pinned: false }}
        threads={[PARENT]}
        expanded
        onToggle={vi.fn()}
        rowProps={rowProps}
        moveTargets={[]}
        onEdit={vi.fn()}
        onTogglePin={vi.fn()}
        onDelete={vi.fn()}
        onMoveThread={vi.fn()}
        resolveDropTarget={() => null}
      />,
    );
  }

  it("标题行 = 抽屉头布局 + depth 1 缩进，18 图标格 + 16 图标，没有透明边框", () => {
    renderGroup();
    const button = within(screen.getByTestId("sidebar-folder-header")).getByRole("button");
    for (const cls of SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS.split(" "))
      expect(button).toHaveClass(cls);
    expect(button).toHaveClass("pl-sidebar-indent-1");
    expect(SIDEBAR_DRAWER_HEADER_CLASS).toBe(`${SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS} pl-3`);
    const cell = within(button).getByTestId("drawer-icon-cell");
    expect(cell).toHaveClass("w-sidebar-icon-cell");
    // 分组图标是 antd 实体图标，尺寸走字号：与项目行同为 16。
    expect(cell.firstElementChild).toHaveStyle({ fontSize: "16px" });
    expect(screen.getByTestId("sidebar-folder-group")).not.toHaveClass("border-transparent");
  });

  it("组内对话由分组提供 depth 2", () => {
    renderGroup();
    expect(screen.getByText("原对话").closest("button")).toHaveClass("pl-sidebar-indent-2");
  });
});

describe("fork / 从对话子分组的竖线", () => {
  it("fork 子组按父行 depth 放竖线，hairline，拖出时的虚线反馈保留", () => {
    useForkExpandStore.setState({ open: { p: true } });
    render(
      <SidebarRowDepthContext.Provider value={2}>
        <ForkGroupRow unit={{ thread: PARENT, kids: [KID] }} rowProps={rowProps} itemProps={{}} />
      </SidebarRowDepthContext.Provider>,
    );
    const kids = screen.getByTestId("sidebar-fork-kids");
    expect(kids).toHaveClass("ml-sidebar-rail-2", "border-l", "border-line-hairline");
    expect(kids).toHaveClass("data-[leaving=true]:border-dashed");
    expect(kids).not.toHaveClass("border-line");
    expect(FORK_KIDS_CLASS).toContain(SIDEBAR_NESTED_RAIL_LINE_CLASS);
    expect(screen.getByText("分叉").closest("button")).toHaveClass("pl-sidebar-fork-kid");
    // 从对话子组用同一条 hairline 竖线。
    expect(SIDEBAR_SLAVE_INDENT_CLASS).toBe(SIDEBAR_NESTED_RAIL_LINE_CLASS);
  });
});
