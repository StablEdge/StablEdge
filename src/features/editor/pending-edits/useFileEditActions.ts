import { useState } from "react";
import type { EditChange } from "../../../generated/commands";
import type { FileEditorTab } from "../../../stores/editorStore";
import { confirmAllFileEdits, revertAllFileEdits } from "../../../components/editor/hunkActions";
import { usePendingEditTarget } from "./usePendingEditTarget";

/** 待确认的「撤销全部」：弹窗确认期间锁定归属对话，确认时不因切换对话而换目标。 */
export interface RevertAllRequest {
  path: string;
  change: EditChange;
  threadId: string;
}

export interface FileEditActions {
  canConfirmAll: boolean;
  confirmingAll: boolean;
  revertingAll: boolean;
  revertAllRequest: RevertAllRequest | null;
  confirmAll: () => Promise<void>;
  requestRevertAll: () => void;
  cancelRevertAll: () => void;
  revertAll: () => Promise<void>;
}

/**
 * 编辑器工具条「保留全部 / 撤销全部」：按改动归属的对话执行（当前对话，或本项目别的对话 /
 * 子代理作用域），撤销仍由宿主按该对话的可写路径授权。没有任何待审改动时不出现按钮。
 */
export function useFileEditActions(
  file: FileEditorTab | null,
  activeThreadId: string | null,
): FileEditActions {
  const [confirmingAllPath, setConfirmingAllPath] = useState<string | null>(null);
  const [revertingAllPath, setRevertingAllPath] = useState<string | null>(null);
  const [revertAllRequest, setRevertAllRequest] = useState<RevertAllRequest | null>(null);
  const target = usePendingEditTarget(file?.path ?? null, activeThreadId);
  const change = target.change;
  const threadId = target.threadId;
  const canConfirmAll = !!file && !!change && !!threadId && !file.dirty && !file.readOnly;

  const confirmAll = async () => {
    if (!file || !canConfirmAll || !threadId || !change) return;
    setConfirmingAllPath(file.path);
    try {
      await confirmAllFileEdits(threadId, change);
    } finally {
      setConfirmingAllPath(null);
    }
  };
  const revertAll = async () => {
    const request = revertAllRequest;
    if (!request) return;
    setRevertAllRequest(null);
    setRevertingAllPath(request.path);
    try {
      await revertAllFileEdits(request.threadId, request.change, request.path);
    } finally {
      setRevertingAllPath(null);
    }
  };

  return {
    canConfirmAll,
    confirmingAll: !!file && confirmingAllPath === file.path,
    revertingAll: !!file && revertingAllPath === file.path,
    revertAllRequest,
    confirmAll,
    requestRevertAll: () => {
      if (!file || !change || !threadId) return;
      setRevertAllRequest({ path: file.path, change, threadId });
    },
    cancelRevertAll: () => setRevertAllRequest(null),
    revertAll,
  };
}
