/**
 * P7-2 抽出：聊天输入框的附件状态机 hook。
 *
 * 收敛三条入口：
 * - 应用内指针拖拽与 Tauri 原生拖入 → `useChatDropTarget` → `processFileDrop`；
 * - 用户点击"附件" / "文件夹"按钮调起系统对话框 → `handleFilePick` / `handleFolderPick`；
 * - 粘贴板图片 / 超长文本 → `handlePaste`（落到 `chat_attachment_save_paste`，见 `usePastedAttachments`）。
 *
 * 这些路径共享 `attachedFiles` 状态（粘贴缩略图的 object URL 由 `useAttachedFilesState` 回收）、
 * chip DOM 与 `isCopyingFiles` 标志；集中后原 ChatView 只需在 JSX 上接 props/handlers。
 */
import { useCallback, useEffect, useState } from "react";
import { useChatDropTarget } from "../../features/chat/composer/useChatDropTarget";
import { useComposerPluginChips } from "../../features/chat/composer/useComposerPluginChips";
import { stageExternalAttachment } from "../../features/chat/composer/stageExternalAttachment";
import { pickDirectoryPaths, pickFilePaths } from "../../platform/dialog";
import { tChat } from "../../i18n/t";
import { logger } from "../../platform/log";
import { modelImageFilesOf } from "./modelImageAttachments";
import { createFileChip, createContextReferenceChip, type AttachedFile } from "./chatInput";
import type { ContextReference } from "../../entities/chat";
import { insertChipAtCaret, trackEditableCaret } from "./chatInput/caretInsert";
import {
  handleEarlyPaste,
  hasUnreadableUriList,
  pasteLinkChip,
  pasteStructuredRef,
  plainTextOf,
  type PasteEventLike,
} from "../../features/chat/composer/composerPaste";
import { insertPastedText } from "../../features/chat/composer/pasteText";
import {
  usePasteImages,
  usePasteLargeText,
} from "../../features/chat/composer/usePastedAttachments";
import { useClipboardFilePaste } from "../../features/chat/composer/useClipboardFilePaste";
import { capturePasteTarget, pasteChipsAtRange } from "../../features/chat/composer/pasteUndo";
import { useAttachedFilesState } from "../../features/chat/composer/useAttachedFilesState";
import { useComposerImageTarget } from "../../features/chat/composer/useComposerImageTarget";

interface UseChatAttachmentsOptions {
  threadId?: string | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  syncFromDom: () => string;
  /**
   * 是否为本栏当前标签。composer 在后台标签也保持挂载以保住草稿，只有 active 实例
   * 注册拖放，否则一次拖入会同时落进后台标签。缺省 true（岛胶囊 / builder）。
   */
  active?: boolean;
  /** 分屏：本栏区域。拖放按指针所在栏路由（platform/chatDropTargets），缺省不分栏。 */
  regionRef?: React.RefObject<HTMLElement | null>;
  /** 是否聚焦栏：只接无落点的投递（右键「添加到对话」）。缺省 true。 */
  primary?: boolean;
  /**
   * 只接住落在这块元素里的拖放（编辑态气泡）；元素需同时带 `data-fs-dropzone`
   * 与 `data-local-file-dropzone`，让输入框让出、让应用内拖拽命中。缺省 = 输入框。
   */
  dropScopeRef?: React.RefObject<HTMLElement | null>;
}

export interface ChatAttachmentsHandle {
  attachedFiles: AttachedFile[];
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
  isCopyingFiles: boolean;
  setIsCopyingFiles: (v: boolean) => void;
  isDragOver: boolean;
  handleFilePick: () => Promise<void>;
  /** 系统对话框选文件夹，与拖入文件夹一样落成目录 chip。 */
  handleFolderPick: () => Promise<void>;
  handlePaste: (e: PasteEventLike) => void;
  /** 直接对外暴露用于 onDragOver / onDrop 的 React 事件处理器（DataTransfer.types 判断仅在内部）。 */
  handleDragOver: (e: React.DragEvent) => void;
  handleDragLeave: (e: React.DragEvent) => void;
  handleDrop: (e: React.DragEvent) => void;
}

export function useChatAttachments({
  threadId,
  editableRef,
  syncFromDom,
  active = true,
  dropScopeRef,
  regionRef,
  primary = true,
}: UseChatAttachmentsOptions): ChatAttachmentsHandle {
  const [attachedFiles, setAttachedFiles] = useAttachedFilesState();
  const [isCopyingFiles, setIsCopyingFiles] = useState(false);
  // 粘贴图片的 base64 编码与落盘是异步的；未完成前 chip 没有 path，发出去就是一张空图片。
  // 单独计数而不复用 isCopyingFiles：选文件 / 拖入结束时会把它置回 false，提前放行。
  const [pendingPasteCount, setPendingPasteCount] = useState(0);

  useEffect(() => {
    const el = editableRef.current;
    return el ? trackEditableCaret(el) : undefined;
  }, [editableRef, active]);
  // 插件包裹（0.4.6）：附件联删、草稿登记与拖拽落点，见 useComposerPluginChips。
  const onPluginChip = useComposerPluginChips(
    { threadId, editableRef, syncFromDom, active, primary, dropScopeRef },
    setAttachedFiles,
  );
  // 查看器里编辑这里的图片后「确定修改」：原位换图。
  useComposerImageTarget({ threadId, editableRef, syncFromDom, setAttachedFiles });

  /**
   * `point`：松手处的视口坐标，第一个 chip 落在那里，其余紧跟其后。
   * `target`：粘贴时记下的选区。传了就等全部落盘后一步替换它，进撤销栈（Q-286-11：逐个 `insertChipAtCaret`
   * 会用 `deleteContents` 删掉全选的原文且撤不回来）。
   */
  const processFileDrop = useCallback(
    async (paths: string[], point?: { x: number; y: number } | null, target?: Range | null) => {
      if (!paths.length) return;
      const el = editableRef.current;
      let at = point ?? null;
      const pasted: AttachedFile[] = [];
      setIsCopyingFiles(true);
      try {
        for (const filePath of paths) {
          try {
            const af = await stageExternalAttachment(filePath, threadId || "");
            if (!af) continue;
            setAttachedFiles((prev) => [...prev, af]);
            if (target !== undefined) pasted.push(af);
            else if (el) insertChipAtCaret(el, createFileChip(af), at);
            at = null;
          } catch {
            // Host 错误可能包含用户原始绝对路径；日志只记阶段，不落路径或异常正文。
            logger.error("Failed to persist attachment");
          }
        }
      } finally {
        setIsCopyingFiles(false);
      }
      if (el && pasted.length > 0) pasteChipsAtRange(el, pasted.map(createFileChip), target);
      syncFromDom();
    },
    [editableRef, syncFromDom, threadId],
  );

  // 工作区对象引用（对话 / 网页 / 子代理）拖进输入框：直接落成引用 chip，无需落盘。
  const processReferenceDrop = useCallback(
    (refs: ContextReference[]) => {
      const el = editableRef.current;
      if (!el || refs.length === 0) return;
      for (const ref of refs) insertChipAtCaret(el, createContextReferenceChip(ref));
      syncFromDom();
    },
    [editableRef, syncFromDom],
  );

  // 指针拖拽与原生拖入的落点；分屏下落到哪一栏按指针位置定（见 useChatDropTarget）。
  const { isDragOver, setIsDragOver } = useChatDropTarget({
    active,
    dropScopeRef,
    regionRef,
    primary,
    onFiles: processFileDrop,
    onReferences: processReferenceDrop,
    onPluginChip,
  });

  // 对话框选中的文件 / 文件夹与拖入走同一流程：chip 插在光标处。
  const handleFilePick = useCallback(async () => {
    const paths = await pickFilePaths({ title: tChat("input.attachPickTitle") });
    if (paths?.length) await processFileDrop(paths);
  }, [processFileDrop]);

  const handleFolderPick = useCallback(async () => {
    const paths = await pickDirectoryPaths({ title: tChat("input.attachFolderPickTitle") });
    if (paths?.length) await processFileDrop(paths);
  }, [processFileDrop]);

  const pasteOptions = {
    threadId,
    editableRef,
    syncFromDom,
    setAttachedFiles,
    setPendingPasteCount,
  };
  const pasteImages = usePasteImages(pasteOptions);
  const pasteLargeText = usePasteLargeText(pasteOptions);
  const fromClipboard = useClipboardFilePaste({ ...pasteOptions, processFileDrop, pasteImages });

  const handlePaste = useCallback(
    (e: PasteEventLike) => {
      // 纯文本粘贴 / 输入框之间复制的 chip / 文件工作区复制的条目。
      const early = handleEarlyPaste(e, editableRef.current, pasteLargeText);
      if (early.kind === "workspaceFiles") {
        void processFileDrop(early.paths, null, capturePasteTarget(editableRef.current));
      }
      if (early.kind === "handled") {
        if (early.files.length > 0) setAttachedFiles((prev) => [...prev, ...early.files]);
        syncFromDom();
      }
      if (early.kind !== "none") return;
      // 结构化引用优先：来自 Office / 代码编辑器选区复制的自定义 MIME → 插入引用 chip。
      if (pasteStructuredRef(e, editableRef.current)) {
        syncFromDom();
        return;
      }

      const items = e.clipboardData?.items;
      if (items) {
        // 只收模型图片通道的格式：image/svg+xml 等按文本 / 文件处理。
        const imageFiles = modelImageFilesOf(items);
        // 资源管理器 / 微信 / Outlook 复制的文件：由 Host 读路径或虚拟文件，见 useClipboardFilePaste。
        // Linux 文件管理器复制的文件 WebKitGTK 只报一个读不出值的 text/uri-list，同样交给 Host。
        if (e.clipboardData?.types?.includes("Files") || hasUnreadableUriList(e)) {
          e.preventDefault();
          fromClipboard.pasteHostFiles(items, imageFiles);
          return;
        }
        if (imageFiles.length > 0) {
          e.preventDefault();
          pasteImages(imageFiles);
          return;
        }
      }
      e.preventDefault();
      const text = plainTextOf(e);
      // 空文本：可能是 WebView 不认的虚拟文件（Outlook 附件、右键粘贴），问一次 Host。
      if (!text) void fromClipboard.pasteVirtualFiles(false);
      else if (pasteLinkChip(text, editableRef.current)) syncFromDom();
      else insertPastedText(editableRef.current, text, pasteLargeText);
    },
    [editableRef, fromClipboard, pasteImages, pasteLargeText, processFileDrop, syncFromDom],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer.types.includes("Files")) setIsDragOver(true);
    },
    [setIsDragOver],
  );

  // 两者都只是收起高亮：真正的落地走 useChatDropTarget。
  const handleDragEnd = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(false);
    },
    [setIsDragOver],
  );

  return {
    attachedFiles,
    setAttachedFiles,
    isCopyingFiles: isCopyingFiles || pendingPasteCount > 0,
    setIsCopyingFiles,
    isDragOver,
    handleFilePick,
    handleFolderPick,
    handlePaste,
    handleDragOver,
    handleDragLeave: handleDragEnd,
    handleDrop: handleDragEnd,
  };
}
