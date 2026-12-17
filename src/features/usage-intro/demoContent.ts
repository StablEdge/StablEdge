/** 导览 Demo 静态数据（只读、不落库、不进入 store）。 */

export interface DemoFileTreeNode {
  name: string;
  kind: "dir" | "file";
  children?: DemoFileTreeNode[];
  /** 演示选中高亮（对应编辑器当前标签）。 */
  selected?: boolean;
}

export const DEMO_FILE_TREE: DemoFileTreeNode[] = [
  {
    name: "my-project",
    kind: "dir",
    children: [
      {
        name: "src",
        kind: "dir",
        children: [
          { name: "main.ts", kind: "file" },
          { name: "utils.ts", kind: "file" },
        ],
      },
      { name: "README.md", kind: "file" },
      { name: "welcome.md", kind: "file", selected: true },
      { name: "package.json", kind: "file" },
    ],
  },
];
