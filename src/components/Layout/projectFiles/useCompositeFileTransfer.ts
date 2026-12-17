import { useCallback, useEffect, useRef, useState } from "react";

import { formatBytes } from "../../../shared/format/bytes";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { EVENT, type FileTransferProgressEvent } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";

export interface CompositeTransferView extends Omit<FileTransferProgressEvent, "phase"> {
  phase: FileTransferProgressEvent["phase"] | "failed";
  error?: string;
}

export type StartCompositeTransfer = (
  sources: string[],
  destDir: string,
  onComplete: () => void,
) => Promise<void>;

export type StartRemoteDownload = (sources: string[]) => Promise<void>;

export function useCompositeFileTransfer() {
  const [transfer, setTransfer] = useState<CompositeTransferView | null>(null);
  const activeRef = useRef(false);

  useEffect(() => {
    let active = true;
    const unlisten = listenHostEvent(EVENT.HOST.FILE_TRANSFER_PROGRESS, (event) => {
      if (!active) return;
      setTransfer((current) => {
        if (current && current.transfer_id !== event.payload.transfer_id) return current;
        return event.payload;
      });
    });
    return () => {
      active = false;
      void unlisten.then((stop) => stop());
    };
  }, []);

  const startTransfer = useCallback(
    async (sources: string[], destDir: string, onComplete: () => void) => {
      if (sources.length === 0 || activeRef.current) return;
      activeRef.current = true;
      const transferId = crypto.randomUUID();
      setTransfer({
        transfer_id: transferId,
        phase: "scanning",
        total_bytes: 0,
        transferred_bytes: 0,
        total_files: 0,
        transferred_files: 0,
        current_path: null,
      });
      try {
        await invokeCmd(CMD.FS_TRANSFER_PATHS, {
          transferId,
          sources,
          destDir,
        });
        onComplete();
      } catch (error) {
        setTransfer((current) =>
          current?.transfer_id === transferId
            ? { ...current, phase: "failed", error: String(error) }
            : current,
        );
      } finally {
        activeRef.current = false;
      }
    },
    [],
  );

  // 远程 → 本机：宿主弹目录选择框，选定后才开始发进度事件；取消则什么也不显示。
  const startDownload = useCallback(async (sources: string[]) => {
    if (sources.length === 0 || activeRef.current) return;
    activeRef.current = true;
    const transferId = crypto.randomUUID();
    try {
      await invokeCmd(CMD.FS_DOWNLOAD_REMOTE, { transferId, sources });
    } catch (error) {
      setTransfer((current) =>
        current?.transfer_id === transferId
          ? { ...current, phase: "failed", error: String(error) }
          : {
              transfer_id: transferId,
              phase: "failed",
              total_bytes: 0,
              transferred_bytes: 0,
              total_files: 0,
              transferred_files: 0,
              current_path: null,
              error: String(error),
            },
      );
    } finally {
      activeRef.current = false;
    }
  }, []);

  return {
    transfer,
    startTransfer,
    startDownload,
    dismissTransfer: () => setTransfer(null),
  };
}

export function transferPercent(transfer: CompositeTransferView): number {
  if (transfer.phase === "completed") return 100;
  if (transfer.total_bytes <= 0) return 0;
  return Math.min(100, Math.round((transfer.transferred_bytes / transfer.total_bytes) * 100));
}

export function transferBytesLabel(transfer: CompositeTransferView): string {
  return `${formatBytes(transfer.transferred_bytes)} / ${formatBytes(transfer.total_bytes)}`;
}
