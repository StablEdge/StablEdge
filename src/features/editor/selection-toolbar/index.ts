/** 编辑器选区工具栏：Office 编辑器只从这里引入。 */
export { EditorSelectionToolbar } from "./EditorSelectionToolbar";
export { EditorAnnotationBatchBar } from "./EditorAnnotationBatchBar";
export { useEditorAnnotationSession } from "./useEditorAnnotationSession";
export { useCanReferToChat } from "./useCanReferToChat";
/** HTML 预览浮条复用的零件：跟选区显隐、摆放与量宽。 */
export { useHeldSelection } from "./useHeldSelection";
export { placeSelectionBar, selectionBarBounds } from "./selectionBarPlacement";
export { useSelectionBarWidth } from "./useSelectionBarWidth";
export {
  EDITOR_ANNOTATE_ACTION,
  EDITOR_ANNOTATE_ACTION_LABEL_KEY,
  EDITOR_ANNOTATION_FILL_VAR,
  EDITOR_QUOTE_TO_CHAT_LABEL_KEY,
  EDITOR_SELECTION_TEST_ID,
  type EditorAnnotateAction,
  type EditorSelectionToolbarHandle,
  type EditorAnnotation,
  type EditorAnnotationBatchBarProps,
  type EditorAnnotationSession,
  type EditorSelectionToolbarProps,
  type EditorSelectionSnapshot,
  type SelectionRect,
} from "./selectionToolbarTypes";
