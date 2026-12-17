import { valueForPath } from "../../../components/Layout/projectFiles/fileTreeStatus";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { isNewFileChangeKind, useGitStore } from "../../../stores/gitStore";
import { DIFF_BASE, type DiffBase } from "./constants";

/** 对比视图左侧的基准内容。 */
export interface DiffBaseline {
  original: string;
  /** 基准是本对话改动前的版本时才能按 hunk 保留 / 撤销（与单栏行号槽同一口径）。 */
  actionable: boolean;
}

/**
 * 实际使用的基准：用户没选过时，有本对话改动就对比改动前，否则对比 Git HEAD；
 * 选了「本对话改动前」但这个文件已没有改动记录（已全部保留 / 撤销）时退回 HEAD。
 */
export function resolveDiffBase(requested: DiffBase | null, hasThreadChange: boolean): DiffBase {
  if (!hasThreadChange) return DIFF_BASE.HEAD;
  return requested ?? DIFF_BASE.THREAD;
}

interface LoadDiffBaselineArgs {
  base: DiffBase;
  threadId: string | null;
  /** 改动记录里登记的路径（`EDIT_CHANGE_DIFF` 按它查）；无改动记录时为 null。 */
  changePath: string | null;
  /** 标签路径（取 Git HEAD 版本用）。 */
  path: string;
}

/** 拉取基准内容；无可对比的基准（非仓库、取失败）返回 null。 */
export async function loadDiffBaseline({
  base,
  threadId,
  changePath,
  path,
}: LoadDiffBaselineArgs): Promise<DiffBaseline | null> {
  if (base === DIFF_BASE.THREAD && threadId && changePath) {
    const diff = await invokeCmd(CMD.EDIT_CHANGE_DIFF, { threadId, path: changePath });
    if (diff) return { original: diff.original, actionable: true };
  }
  const resp = await invokeCmd(CMD.GIT_FILE_BASELINE, { path });
  if (resp.found) return { original: resp.content, actionable: false };
  // HEAD 里没有：新建 / 未跟踪文件以空基准对照（整页新增），其余情况没有可对比的版本。
  const kind = valueForPath(useGitStore.getState().changedByPath, path);
  return isNewFileChangeKind(kind) ? { original: "", actionable: false } : null;
}
