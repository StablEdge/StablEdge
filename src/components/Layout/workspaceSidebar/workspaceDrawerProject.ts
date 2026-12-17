/**
 * 项目抽屉的项目专属操作 props。
 *
 * 叶子模块：`WorkspaceDrawer`（原名转出）与它渲染的 `WorkspaceDrawerHeader`、`drawerMenuEntries` 都用它，
 * 放在这里断开抽屉 ↔ 抽屉头 / 菜单项之间的模块循环。
 */
import type { CompositeMemberInfo } from "../../../generated/commands";

/** 项目专属操作；全局抽屉不传 → 不渲染置顶 / 重命名。 */
export interface WorkspaceDrawerProject {
  isPinned: boolean;
  availability?: string;
  onTogglePin: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  /** SSH 远程项目时传入：渲染插头徽标 + 按连接状态着色；本地项目不传。 */
  remote?: {
    /** `connecting` / `connected` / ...（null = 尚未尝试连接）。 */
    status: string | null;
    /** 编辑绑定的 SSH 连接；未绑定 profile 时不传。 */
    onEditConnection?: () => void;
  };
  /** 联调组时传入：渲染层叠徽标 + 展开时的成员清单（null = 加载中）。 */
  composite?: {
    members: CompositeMemberInfo[] | null;
    /** 打开成员编辑弹窗；成员清单还在加载时不给点。 */
    onEditMembers: () => void;
  };
  /** 本地单项目：检测出多个独立 Git 仓库时可转换为联调组。 */
  onConvertToComposite?: () => void;
  /** 未归档的项目传：菜单「归档项目」。 */
  onArchive?: () => void;
  /** 暂留的已归档当前项目传：菜单换成「恢复项目」。 */
  onRestore?: () => void;
  /** 找不到文件夹的本地项目传：感叹号可点、菜单多「重新定位项目文件夹…」。 */
  onRelocate?: () => void;
}
