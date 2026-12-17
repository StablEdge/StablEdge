/**
 * 运行详情编辑区标签（方案 §11.6 决策 3）：同一仓库的同一运行只开一个标签，再次打开只激活。
 * 标签不持久化（`editorPersistence` 只存文件 / 浏览器 / 子代理），重启后从状态栏重新打开。
 */
import type { CicdRun } from "../../generated/commands";
import { useEditorStore } from "../../stores/editorStore";
import type { CicdRunEditorTab } from "../../stores/editorTabs";
import { rootKey } from "../git-actions/gitActionsNotice";

export const CICD_RUN_TAB_ID_PREFIX = "cicd_run:";
const TITLE_MAX_CHARS = 32;

export function cicdRunTabId(root: string, runId: string): string {
  return `${CICD_RUN_TAB_ID_PREFIX}${rootKey(root)}|${runId}`;
}

export function cicdRunTabTitle(run: Pick<CicdRun, "name" | "number">): string {
  const base = run.number !== null ? `${run.name} #${run.number}` : run.name;
  return base.length > TITLE_MAX_CHARS ? `${base.slice(0, TITLE_MAX_CHARS - 1)}…` : base;
}

export function newCicdRunTab(
  root: string,
  run: Pick<CicdRun, "id" | "name" | "number">,
): CicdRunEditorTab {
  return {
    id: cicdRunTabId(root, run.id),
    kind: "cicd_run",
    rootPath: root,
    runId: run.id,
    title: cicdRunTabTitle(run),
    loading: false,
    error: null,
  };
}

export function openCicdRunTab(root: string, run: Pick<CicdRun, "id" | "name" | "number">): void {
  const tab = newCicdRunTab(root, run);
  const store = useEditorStore.getState();
  if (store.tabs.some((t) => t.id === tab.id)) {
    store.setActive(tab.id);
    return;
  }
  useEditorStore.setState((s) => ({ tabs: [...s.tabs, tab], activeKey: tab.id }));
}
