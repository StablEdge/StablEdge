/**
 * 并排面板单测的组件替身。各测试文件自己 vi.mock `platform/invoke` 与 `MonacoEditor`
 * （用 {@link MonacoStub}）；宽度与 store 夹具见 `previewSplitTestUtils.ts`。
 */
import { EditorFileBody } from "../side-by-side-diff/EditorFileBody";
import { useEditorStore, type FileEditorTab } from "../../../stores/editorStore";
import { useFileViewMode } from "../../../stores/filePreviewModeStore";

/** 替身 Monaco：受控 textarea，输入即回调 onChange。 */
export function MonacoStub(props: { path: string; value: string; onChange: (v: string) => void }) {
  return (
    <textarea
      data-testid="monaco"
      data-path={props.path}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}

/** 与 `EditorPane` 同口径：从 store 取标签与缓冲区，按文件的视图模式渲染主体。 */
export function StoreFileBody({ path }: { path: string }) {
  const tab = useEditorStore((s) =>
    s.tabs.find((t): t is FileEditorTab => t.kind === "file" && t.path === path),
  );
  const content = useEditorStore((s) => s.documentContentByPath[path]);
  const setContent = useEditorStore((s) => s.setContent);
  const viewMode = useFileViewMode(path);
  if (!tab) return null;
  const doc = content === undefined ? tab : { ...tab, content };
  return (
    <EditorFileBody
      tab={doc}
      preview={viewMode !== "code"}
      viewMode={viewMode}
      threadId={null}
      onChange={(v) => setContent(path, v)}
      onSave={() => undefined}
      onSelectionCharsChange={() => undefined}
    />
  );
}
