/**
 * 粘贴其他应用复制的文件（0010）。
 *
 * 1. 资源管理器复制的文件 / 文件夹：剪贴板里有 CF_HDROP 路径，WebView 给的 File 不带路径，
 *    由 Host 读文件列表（`FS_CLIPBOARD_FILE_PATHS`）按拖入流程落附件；
 * 2. 微信、Outlook 等复制的虚拟文件：没有路径，只有 `FileGroupDescriptorW` + `FileContents`，
 *    Host 读出内容存进对话附件目录（见 `virtualFilePaste`），这里落成文件 chip；
 * 3. 都读不出来但 WebView 看到了文件：提示用户改用拖入，不静默丢弃。
 *
 * 只有位图（截图）时同步先放占位 chip、并行问 Host，有文件列表再撤掉，保持截图粘贴即时。
 *
 * 1、2 都是 await 之后才插 chip：粘贴事件里先记下选区，落盘后一步替换它，Ctrl+Z 能把被替换的文字
 * 拿回来（Q-286-11）。
 */
import { useCallback, useMemo } from "react";
import type React from "react";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { createFileChip, type AttachedFile } from "../../../components/Chat/chatInput";
import { hasNonImageFile } from "../../../components/Chat/modelImageAttachments";
import { NEW_THREAD_DRAFT_KEY } from "../draft/constants";
import { usePasteNoticeStore } from "./pasteNotice";
import { capturePasteTarget, pasteChipsAtRange } from "./pasteUndo";
import { readVirtualClipboardFiles } from "./virtualFilePaste";

interface ClipboardFilePasteOptions {
  threadId: string | null | undefined;
  editableRef: React.RefObject<HTMLDivElement | null>;
  syncFromDom: () => void;
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
  /** `target`：粘贴时记下的选区，全部落盘后一步替换它。 */
  processFileDrop: (paths: string[], point: null, target: Range | null) => Promise<void>;
  pasteImages: (imageFiles: File[], proceed?: Promise<boolean>) => void;
}

export interface ClipboardFilePaste {
  /** 剪贴板类型里有 `Files` 时调用；`imageFiles` 是其中模型图片通道接受的位图。 */
  pasteHostFiles: (items: DataTransferItemList, imageFiles: File[]) => void;
  /**
   * 只问虚拟文件：WebView 不报 `Files`（Chromium 不认虚拟文件）、粘贴内容又是空文本时调用。
   * 返回存成附件的个数。`target` 缺省为调用时（await 之前）的选区。
   */
  pasteVirtualFiles: (expectFiles: boolean, target?: Range | null) => Promise<number>;
}

export function useClipboardFilePaste(options: ClipboardFilePasteOptions): ClipboardFilePaste {
  const { threadId, editableRef, syncFromDom, setAttachedFiles, processFileDrop, pasteImages } =
    options;
  const reportVirtualFile = usePasteNoticeStore((s) => s.reportVirtualFile);

  const pasteVirtualFiles = useCallback(
    async (expectFiles: boolean, target = capturePasteTarget(editableRef.current)) => {
      const outcome = await readVirtualClipboardFiles(threadId || "", expectFiles);
      const el = editableRef.current;
      if (outcome.files.length > 0) {
        setAttachedFiles((prev) => [...prev, ...outcome.files]);
        // 进撤销栈（0070），一组文件一步，替换的是粘贴时的选区而不是回来时的光标。
        if (el) pasteChipsAtRange(el, outcome.files.map(createFileChip), target);
        syncFromDom();
      }
      if (outcome.needsNotice) reportVirtualFile(threadId || NEW_THREAD_DRAFT_KEY);
      return outcome.files.length;
    },
    [editableRef, reportVirtualFile, setAttachedFiles, syncFromDom, threadId],
  );

  const pasteHostFiles = useCallback(
    (items: DataTransferItemList, imageFiles: File[]) => {
      const target = capturePasteTarget(editableRef.current);
      const viaHost = invokeCmd(CMD.FS_CLIPBOARD_FILE_PATHS)
        .catch(() => [] as string[])
        .then((paths) => paths.length > 0 && (void processFileDrop(paths, null, target), true));
      const proceed = viaHost.then((handled) => !handled);
      if (imageFiles.length > 0 && !hasNonImageFile(items)) {
        pasteImages(imageFiles, proceed);
        return;
      }
      // WebView 看到了非图片文件（或文件列表为空）却没有路径：多半是虚拟文件。
      void proceed.then(async (go) => {
        if (!go) return;
        const stored = await pasteVirtualFiles(true, target);
        if (stored === 0 && imageFiles.length > 0) pasteImages(imageFiles);
      });
    },
    [editableRef, pasteImages, pasteVirtualFiles, processFileDrop],
  );

  // 稳定引用：调用方把整个对象放进 useCallback 依赖。
  return useMemo(
    () => ({ pasteHostFiles, pasteVirtualFiles }),
    [pasteHostFiles, pasteVirtualFiles],
  );
}
