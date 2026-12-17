import { describe, expectTypeOf, it } from "vitest";
import type { MasterSlaveGroupRowProps } from "../../../features/chat/master-slave/sidebar/MasterSlaveGroupRow";
import type { MasterThreadRowProps } from "../../../features/chat/master-slave/sidebar/MasterThreadRow";
import type { ProjectDrawerListProps } from "../../../features/chat/master-slave/sidebar/ProjectDrawerList";
import type { ForkGroupRowProps } from "../../../features/chat/sidebarForks/ForkGroupRow";
import type { SidebarThreadRowProps as ListRowProps } from "./SidebarThreadList";
import type { SidebarThreadRowProps } from "./sidebarRowTypes";

/** 行交互 props 下沉到 sidebarRowTypes（纯类型），断开 SidebarThreadList ↔ MasterThreadRow / ForkGroupRow 的循环。 */
describe("SidebarThreadRowProps 下沉为叶子模块", () => {
  it("SidebarThreadList 仍按原名导出同一个类型", () => {
    expectTypeOf<ListRowProps>().toEqualTypeOf<SidebarThreadRowProps>();
  });

  it("列表传给各行组件的 rowProps 仍是同一个类型", () => {
    expectTypeOf<MasterThreadRowProps["rowProps"]>().toEqualTypeOf<SidebarThreadRowProps>();
    expectTypeOf<ForkGroupRowProps["rowProps"]>().toEqualTypeOf<SidebarThreadRowProps>();
    expectTypeOf<MasterSlaveGroupRowProps["rowProps"]>().toEqualTypeOf<SidebarThreadRowProps>();
    expectTypeOf<ProjectDrawerListProps["rowProps"]>().toEqualTypeOf<SidebarThreadRowProps>();
  });

  it("字段与原接口逐一对应", () => {
    expectTypeOf<SidebarThreadRowProps>().toEqualTypeOf<{
      activeThreadId: string | null;
      onSwitch: (id: string) => void;
      onDelete: (id: string) => void;
      onRename: (id: string, title: string) => void;
      onTogglePin: (id: string, isPinned: boolean) => void;
    }>();
  });
});
