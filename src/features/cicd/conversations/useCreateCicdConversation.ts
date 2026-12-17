import { useCallback, useRef, useState } from "react";
import type { WorkspaceInfo } from "../../../generated/commands";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import { pendingThreadCreate } from "../../../stores/chatActions/threadWorkspaceAction";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { GitNotice } from "../../git-actions/gitActionsNotice";
import { cicdErrorNotice } from "../cicdLogic";
import { useCicdConversationStore } from "./cicdConversationStore";
import {
  activeLocalWorkspace,
  soleRepo,
  type CicdConversationTarget,
} from "./cicdConversationTargets";

/**
 * 在项目下新建对话并绑定仓库；绑定失败时删掉刚建的空对话，再把错误抛给调用方。
 * 绑定要等宿主把对话落库后才能做，否则宿主查不到对话。
 */
export async function createCicdConversation(target: CicdConversationTarget): Promise<string> {
  const chat = useChatStore.getState();
  const threadId = chat.createThread(target.workspaceUuid);
  try {
    await pendingThreadCreate(threadId);
    await useCicdConversationStore.getState().bind(threadId, target.repoRoot);
    return threadId;
  } catch (error) {
    await useChatStore
      .getState()
      .deleteThread(threadId)
      .catch((cleanupError: unknown) =>
        logger.warn("[cicd] 删除绑定失败的空对话失败:", cleanupError),
      );
    throw error;
  }
}

export interface CreateCicdConversation {
  busy: boolean;
  /** 选择弹层是否打开。 */
  picking: boolean;
  /** 正在选仓库的项目；`null` 时弹层在选项目。 */
  workspace: WorkspaceInfo | null;
  /** `workspace` 里可绑定的仓库根；`null` 为还在查找。 */
  repos: string[] | null;
  error: GitNotice | null;
  /** 「+」：活动本地项目只有一个仓库时直接新建，有多个时选仓库，否则先选项目。 */
  start: () => void;
  pickWorkspace: (workspace: WorkspaceInfo) => void;
  pickRepo: (repoRoot: string) => void;
  /** 从选仓库回到选项目。 */
  back: () => void;
  cancelPick: () => void;
  clearError: () => void;
}

export function useCreateCicdConversation(): CreateCicdConversation {
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [repos, setRepos] = useState<string[] | null>(null);
  const [error, setError] = useState<GitNotice | null>(null);
  // 查找期间用户可能已回退或换了项目：只认最近一次查找的结果。
  const lookup = useRef(0);

  const run = useCallback(async (target: CicdConversationTarget): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await createCicdConversation(target);
      return true;
    } catch (e) {
      setError(cicdErrorNotice(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const close = useCallback(() => {
    lookup.current += 1;
    setPicking(false);
    setWorkspace(null);
    setRepos(null);
  }, []);

  /** 查项目里的仓库：只有一个就直接新建（成功后关弹层），否则打开选仓库。 */
  const openWorkspace = useCallback(
    async (ws: WorkspaceInfo) => {
      const seq = ++lookup.current;
      setError(null);
      setWorkspace(ws);
      setRepos(null);
      let candidates: string[];
      setBusy(true);
      try {
        candidates = await invokeCmd(CMD.CICD_REPO_CANDIDATES, { workspaceUuid: ws.uuid });
      } catch (e) {
        if (seq !== lookup.current) return;
        setRepos([]);
        setPicking(true);
        setError(cicdErrorNotice(e));
        return;
      } finally {
        setBusy(false);
      }
      if (seq !== lookup.current) return;
      setRepos(candidates);
      const only = soleRepo(candidates);
      if (!only) {
        setPicking(true);
        return;
      }
      if (await run({ workspaceUuid: ws.uuid, repoRoot: only })) close();
    },
    [run, close],
  );

  const start = useCallback(() => {
    if (busy) return;
    setError(null);
    const active = activeLocalWorkspace(useWorkspaceStore.getState().state);
    if (active) void openWorkspace(active);
    else setPicking(true);
  }, [busy, openWorkspace]);

  const pickWorkspace = useCallback(
    (ws: WorkspaceInfo) => {
      if (busy) return;
      setPicking(true);
      void openWorkspace(ws);
    },
    [busy, openWorkspace],
  );

  const pickRepo = useCallback(
    (repoRoot: string) => {
      if (busy || !workspace) return;
      void run({ workspaceUuid: workspace.uuid, repoRoot }).then((ok) => {
        if (ok) close();
      });
    },
    [busy, workspace, run, close],
  );

  const back = useCallback(() => {
    lookup.current += 1;
    setWorkspace(null);
    setRepos(null);
    setError(null);
  }, []);

  const cancelPick = useCallback(() => {
    close();
    setError(null);
  }, [close]);
  const clearError = useCallback(() => setError(null), []);

  return {
    busy,
    picking,
    workspace,
    repos,
    error,
    start,
    pickWorkspace,
    pickRepo,
    back,
    cancelPick,
    clearError,
  };
}
