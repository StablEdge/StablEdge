/**
 * 「注释并新建对话」的保存：组装注释，在同一项目里新建对话并把注释 chip 预填进它的输入框，
 * 不自动发送（复用「在旁边提问」的开对话通道，与 Office 的「标注并新建对话」同一条路）。
 *
 * 新对话在打开前还没有自己的目录，截图无处落盘，所以这一条不附截图；也不打编号圆点
 * （圆点跟着「写进了哪个对话的输入框」走，新对话的 chip 删掉时无从同步）。
 */
import { useCallback } from "react";
import { askContentInSidePane } from "../../side-ask/sideAsk";
import { allComposerAnnotations, nextAnnotationId } from "./composerAnnotations";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";
import { buildSelectionAnnotation } from "./selectionAnnotation";
import type { SourceContext } from "./sourceLines";
import type { LayerSelection } from "./useAnnotationSelection";
import type { SaveResult } from "./useSaveAnnotation";

export interface SaveToNewChatDeps extends SourceContext {
  file: string;
}

export function useSaveToNewChat({ file, getSource, dirty }: SaveToNewChatDeps) {
  return useCallback(
    async (selection: LayerSelection, comment: string): Promise<SaveResult> => {
      const store = useHtmlAnnotationStore.getState();
      const annotation = await buildSelectionAnnotation({
        id: nextAnnotationId(allComposerAnnotations(), file, store.peekNextId(file)),
        file,
        selection,
        comment,
        screenshot: null,
        source: { getSource, dirty },
      });
      const opened = askContentInSidePane([{ kind: "htmlAnnotationRef", ref: annotation }], {
        mode: "into",
      });
      return { outcome: opened ? "openedNewChat" : "failed", targetTitle: "" };
    },
    [file, getSource, dirty],
  );
}
