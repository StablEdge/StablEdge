import { EDITOR_DEFAULT_PANE_ID } from "../components/editor/constants";
import type { TabKindPaneBinding } from "./editorSplitLayout";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  defaultWorkspaceLayout,
  editorLeafId,
  makeWorkspaceLeaf,
  type WorkspaceNode,
} from "./workspaceLayoutTree";

/** 官方预设，按展示顺序排列：从最简到最全。 */
export const OFFICIAL_WORKSPACE_LAYOUT_IDS = ["chat", "office", "code"] as const;

export type OfficialWorkspaceLayoutId = (typeof OFFICIAL_WORKSPACE_LAYOUT_IDS)[number];

/** 新安装首次启动采用的预设：只留一个对话区，导览结束后再问用户要不要调布局。 */
export const FRESH_INSTALL_WORKSPACE_LAYOUT_ID: OfficialWorkspaceLayoutId = "chat";

const editor = (paneId = EDITOR_DEFAULT_PANE_ID) => makeWorkspaceLeaf(editorLeafId(paneId));
const files = () => makeWorkspaceLeaf(WORKSPACE_PANE_KIND.FILE);
const conversation = () => makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION);
const terminal = () => makeWorkspaceLeaf(WORKSPACE_PANE_KIND.TERMINAL);

/**
 * 官方预设布局树。
 *
 * - 仅对话：与办公同一棵树，只显示对话；其余板块留在树里，打开后回到原位。
 * - 办公：默认只显示左编辑器、右对话；文件与终端保留在布局树中供顶部栏随时开启。
 * - 代码：左文件，中编辑器（上代码 / 下独立终端），右对话。
 */
export function officialWorkspaceLayout(id: OfficialWorkspaceLayoutId): WorkspaceNode {
  if (id === "code") {
    return {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.16,
      children: [
        files(),
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.74,
          children: [
            {
              type: "split",
              direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
              ratio: 0.68,
              children: [editor(EDITOR_DEFAULT_PANE_ID), terminal()],
            },
            conversation(),
          ],
        },
      ],
    };
  }
  return defaultWorkspaceLayout(EDITOR_DEFAULT_PANE_ID);
}

/** 官方预设对应的板块显隐：仅对话只留对话，办公显示编辑器 + 对话，代码全开。 */
export function officialPaneHidden(id: OfficialWorkspaceLayoutId): {
  file: boolean;
  conversation: boolean;
  editor: boolean;
  terminal: boolean;
} {
  switch (id) {
    case "chat":
      return { file: true, conversation: false, editor: true, terminal: true };
    case "office":
      return { file: true, conversation: false, editor: false, terminal: true };
    case "code":
      return { file: false, conversation: false, editor: false, terminal: false };
  }
}

/** 终端已是独立工作区，不再参与编辑器标签种类固定。 */
export function officialLayoutTabKindPane(_id: OfficialWorkspaceLayoutId): TabKindPaneBinding {
  return {};
}
