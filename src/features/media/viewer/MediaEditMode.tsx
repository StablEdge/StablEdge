/**
 * 查看器编辑模式（方案 §6）：文件名行 + ImageAnnotator + 合并后的单条工具栏 + 「放弃修改？」确认。
 * 标注工具组由 ImageAnnotator 经 portal 填进工具栏，版式与查看态一致（`MediaViewerFrame`）。
 * 编辑态不显示左右箭头，点遮罩不关。
 * 改动数、忙碌态都是本组件的局部状态：退出编辑模式即卸载，dirty 自然清零。
 */
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { ImageAnnotator, type ImageAnnotatorHandle } from "../image-editor/ImageAnnotator";
import { MediaEditTitle, MediaEditToolbar } from "./MediaEditToolbar";
import {
  MEDIA_EDIT_ACTION,
  applyEditedImageToComposer,
  attachEditedImage,
  canApplyToComposer,
  reportMediaEditFailure,
  saveEditedImage,
  type MediaEditAction,
} from "./mediaEditActions";
import { MediaStagePlaceholder } from "./MediaImageStage";
import { MEDIA_EDIT_CONFIRM_Z_CLASS, MEDIA_I18N_NS } from "./mediaViewerConstants";
import { MediaViewerFrame } from "./MediaViewerFrame";
import type { MediaItem, MediaViewerOrigin } from "./mediaViewerTypes";
import type { MediaSourceState } from "./useMediaSource";

/** 确认框关掉后要做的事：只退出编辑模式，或连查看器一起关。 */
type LeaveIntent = "exit" | "close";

export interface MediaEditModeProps {
  item: MediaItem;
  source: MediaSourceState;
  /** 所在对话；为空时「插入对话」按当前对话处理。 */
  threadId: string | null;
  /** 打开来源；输入框 chip 打开时多一个「确定修改」。 */
  origin?: MediaViewerOrigin | null;
  /** 回到查看态。 */
  onExit: () => void;
  /** 关闭整个查看器。 */
  onClose: () => void;
}

export function MediaEditMode({
  item,
  source,
  threadId,
  origin = null,
  onExit,
  onClose,
}: MediaEditModeProps) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  // 进入编辑时定一次：编辑中途 chip 被删，点「确定修改」会提示原图已不在。
  const [applyChipId] = useState(() =>
    origin?.kind === "composer" && canApplyToComposer(origin.chipId) ? origin.chipId : null,
  );
  const annotatorRef = useRef<ImageAnnotatorHandle>(null);
  const [changeCount, setChangeCount] = useState(0);
  const [busy, setBusy] = useState<MediaEditAction | null>(null);
  const [pendingLeave, setPendingLeave] = useState<LeaveIntent | null>(null);
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const ready = source.status === "ready";

  const leave = useCallback(
    (intent: LeaveIntent) => (intent === "close" ? onClose() : onExit()),
    [onClose, onExit],
  );

  const requestLeave = useCallback(
    (intent: LeaveIntent) => {
      if (annotatorRef.current?.hasChanges()) setPendingLeave(intent);
      else leave(intent);
    },
    [leave],
  );

  /** 导出 PNG 并交给出口；成功返回 true。失败只提示，留在编辑态。 */
  const run = useCallback(
    async (action: MediaEditAction): Promise<boolean> => {
      const handle = annotatorRef.current;
      if (!handle || busy) return false;
      setBusy(action);
      try {
        const blob = await handle.exportPng();
        if (action === MEDIA_EDIT_ACTION.ATTACH) {
          await attachEditedImage(item, blob, threadId);
          return true;
        }
        if (action === MEDIA_EDIT_ACTION.APPLY) {
          if (!applyChipId) return false;
          await applyEditedImageToComposer(item, blob, applyChipId);
          return true;
        }
        return (await saveEditedImage(item, blob)) !== null;
      } catch (error: unknown) {
        reportMediaEditFailure(action, error);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [applyChipId, busy, item, threadId],
  );

  const saveAs = useCallback(
    async (after: LeaveIntent) => {
      if (await run(MEDIA_EDIT_ACTION.SAVE_AS)) leave(after);
    },
    [leave, run],
  );

  /** 插入对话 / 确定修改：成功后关掉查看器，回到输入框。 */
  const finish = useCallback(
    async (action: MediaEditAction) => {
      if (await run(action)) onClose();
    },
    [onClose, run],
  );

  const confirmDiscard = useCallback(() => {
    const intent = pendingLeave ?? "exit";
    setPendingLeave(null);
    annotatorRef.current?.reset();
    leave(intent);
  }, [leave, pendingLeave]);

  const saveFromDialog = useCallback(() => {
    const intent = pendingLeave ?? "exit";
    setPendingLeave(null);
    void saveAs(intent);
  }, [pendingLeave, saveAs]);

  return (
    <>
      <MediaViewerFrame
        title={<MediaEditTitle name={item.name} changeCount={changeCount} />}
        stage={
          ready ? (
            <ImageAnnotator
              ref={annotatorRef}
              imageSrc={source.src}
              onDirtyChange={setChangeCount}
              onEscape={() => requestLeave("exit")}
              keyboardEnabled={pendingLeave === null}
              toolbarSlot={toolsSlot}
            />
          ) : (
            <MediaStagePlaceholder failed={source.status === "failed"} />
          )
        }
        toolbar={
          <MediaEditToolbar
            actionsDisabled={!ready || busy !== null}
            canApply={applyChipId !== null}
            onToolsSlot={setToolsSlot}
            onDiscard={() => requestLeave("exit")}
            onSaveAs={() => void saveAs("exit")}
            onAttach={() => void finish(MEDIA_EDIT_ACTION.ATTACH)}
            onApply={() => void finish(MEDIA_EDIT_ACTION.APPLY)}
            onClose={() => requestLeave("close")}
          />
        }
      />
      {pendingLeave && (
        <PreviewConfirmDialog
          title={t("imageEditor.discardConfirm.title")}
          cancelLabel={t("imageEditor.discardConfirm.continue")}
          secondaryConfirmLabel={t("imageEditor.saveAs")}
          confirmLabel={t("imageEditor.discard")}
          danger
          layerClassName={MEDIA_EDIT_CONFIRM_Z_CLASS}
          onCancel={() => setPendingLeave(null)}
          onSecondaryConfirm={saveFromDialog}
          onConfirm={confirmDiscard}
        >
          <p className="text-body text-fg">
            {t("imageEditor.discardConfirm.body", { count: changeCount })}
          </p>
        </PreviewConfirmDialog>
      )}
    </>
  );
}
