import type { TFunction } from "i18next";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { drawerMenuEntries } from "./drawerMenuEntries";
import type { WorkspaceDrawerProject as DrawerProject } from "./WorkspaceDrawer";
import type { WorkspaceDrawerProject } from "./workspaceDrawerProject";

const t = ((key: string) => key) as unknown as TFunction<"workspace">;

type MenuProject = Parameters<typeof drawerMenuEntries>[0]["project"];

function keysOf(project?: WorkspaceDrawerProject): string[] {
  return drawerMenuEntries({ t, project, onCreateThread: vi.fn(), onStartRename: vi.fn() }).map(
    (entry) => (entry ? entry.key : String(entry)),
  );
}

/** 项目操作 props 下沉到 workspaceDrawerProject，断开 WorkspaceDrawer ↔ 抽屉头 / 菜单项的循环。 */
describe("WorkspaceDrawerProject 下沉为叶子模块", () => {
  it("WorkspaceDrawer 仍按原名导出同一个类型，菜单项收的也是它", () => {
    expectTypeOf<DrawerProject>().toEqualTypeOf<WorkspaceDrawerProject>();
    expectTypeOf<MenuProject>().toEqualTypeOf<WorkspaceDrawerProject | undefined>();
  });

  it("项目菜单照旧按传入的项目操作出项", () => {
    const onDelete = vi.fn();
    const project: WorkspaceDrawerProject = {
      isPinned: true,
      onTogglePin: vi.fn(),
      onRename: vi.fn(),
      onDelete,
      remote: { status: null, onEditConnection: vi.fn() },
      composite: { members: null, onEditMembers: vi.fn() },
    };
    expect(keysOf(project)).toEqual([
      "new",
      "false",
      "false",
      "null",
      "false",
      "pin",
      "rename",
      "ssh",
      "members",
      "false",
      "null",
      "false",
      "false",
      "delete",
    ]);
    const entries = drawerMenuEntries({ t, project, onStartRename: vi.fn() });
    const del = entries.find((entry) => entry && entry.key === "delete");
    expect(del && del.onSelect).toBe(onDelete);
    expect(keysOf()).toEqual(["new", ...Array<string>(13).fill("false")]);
  });
});
