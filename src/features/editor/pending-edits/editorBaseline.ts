import type { EditChange } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { isNewFileChangeKind, useGitStore } from "../../../stores/gitStore";
import { valueForPath } from "../../../components/Layout/projectFiles/fileTreeStatus";

/** 单栏编辑器行号槽的对照基线。 */
export interface EditorBaseline {
  /** null = 无基线，不画行号槽。 */
  baseline: string | null;
  /** 基线来自某个对话的待审改动：铺整行底色、显示红行块与保留 / 撤销按钮。 */
  actionable: boolean;
}

/**
 * 取对照基线：有待审改动（当前对话或本项目别的对话）时用该对话的基线，否则回落 git HEAD。
 * HEAD 基线只是「相对上次提交」的提示，不可逐块保留 / 撤销。
 */
export async function loadEditorBaseline(
  path: string,
  threadId: string | null,
  change: EditChange | undefined,
): Promise<EditorBaseline> {
  if (threadId && change && !change.binary) {
    const diff = await invokeCmd(CMD.EDIT_CHANGE_DIFF, { threadId, path: change.path });
    if (diff) return { baseline: diff.original, actionable: true };
  }
  const resp = await invokeCmd(CMD.GIT_FILE_BASELINE, { path });
  if (resp.found) return { baseline: resp.content, actionable: false };
  // 无 HEAD 基线：git 状态判定为新建 / 未跟踪时以空基线对照（整文全绿）；否则（非仓库 /
  // 取基线失败）不画。按归一化路径匹配，避免 Windows 反斜杠与 git 正斜杠混排漏命中。
  const kind = valueForPath(useGitStore.getState().changedByPath, path);
  return { baseline: isNewFileChangeKind(kind) ? "" : null, actionable: false };
}

/** 文件相对 git HEAD 有没有改动（决定是否提示「不在任何对话的待审列表里」）。 */
export function useHasHeadChange(path: string): boolean {
  return useGitStore((s) => valueForPath(s.changedByPath, path) !== undefined);
}
