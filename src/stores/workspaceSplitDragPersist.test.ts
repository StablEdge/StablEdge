import { beforeEach, describe, expect, it, vi } from "vitest";

const prefs = vi.hoisted(() => ({
  set: vi.fn(),
  values: {} as Record<string, string | undefined>,
  loaded: false,
}));

vi.mock("./uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => prefs,
    subscribe: () => () => {},
  },
}));

import { PREF_KEY_CHAT_WORKSPACE_LAYOUT } from "../components/Layout/layoutPrefs";
import { EDITOR_DEFAULT_PANE_ID } from "../components/editor/constants";
import { __resetWorkspaceLayoutForTests, useWorkspaceLayoutStore } from "./workspaceLayoutStore";
import {
  defaultWorkspaceLayout,
  projectVisibleLayout,
  type WorkspaceBranch,
  type WorkspaceLeafId,
  type WorkspaceRenderBranch,
} from "./workspaceLayoutTree";
import { planSplitDrag } from "./workspaceSplitDrag";

const store = () => useWorkspaceLayoutStore.getState();
const TOTAL = 1600;

/** 最小宽度远小于各栏实际宽度，夹取不介入，只看像素换算。 */
const ctx = {
  isVisible: () => true,
  minSizeOf: (_leafId: WorkspaceLeafId) => ({ width: 100, height: 100 }),
};

/** 默认布局：文件 | (编辑器/终端 | 对话)。返回右栏（对话区）像素宽。 */
function rightColumnPx(root: WorkspaceBranch): number {
  const inner = root.children[1] as WorkspaceBranch;
  return (1 - inner.ratio) * (1 - root.ratio) * TOTAL;
}

beforeEach(() => {
  prefs.set.mockClear();
  prefs.values = {};
  __resetWorkspaceLayoutForTests();
});

describe("setSplitRatios 持久化", () => {
  it("拖左侧分隔条的结果一次落库，读回后右栏像素仍与拖拽前一致", () => {
    const before = defaultWorkspaceLayout(EDITOR_DEFAULT_PANE_ID) as WorkspaceBranch;
    const rightBefore = rightColumnPx(before);
    const render = projectVisibleLayout(before, () => true) as WorkspaceRenderBranch;
    const plan = planSplitDrag(render, TOTAL, 0.3, ctx);

    store().setSplitRatios([{ path: render.path, ratio: plan.ratio }, ...plan.updates]);

    const writes = prefs.set.mock.calls.filter(([key]) => key === PREF_KEY_CHAT_WORKSPACE_LAYOUT);
    expect(writes).toHaveLength(1);

    // 模拟重启：偏好里只有刚写进去的那份布局，重新装载。
    prefs.values = { [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: writes[0][1] as string };
    __resetWorkspaceLayoutForTests();
    store().hydrate();

    const after = store().root as WorkspaceBranch;
    expect(after.ratio).toBeCloseTo(0.3);
    expect(rightColumnPx(after)).toBeCloseTo(rightBefore);
  });

  it("空列表不落库", () => {
    store().setSplitRatios([]);
    expect(prefs.set).not.toHaveBeenCalled();
  });
});
