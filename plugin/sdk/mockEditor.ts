import type {
  PluginEditorApi,
  PluginEditorDocument,
  PluginEditorMode,
  PluginEditorSaveResult,
} from "./workspace";

const MOCK_DOCUMENT_NAME = "untitled.txt";
const MOCK_DOCUMENT_MEDIA_TYPE = "text/plain";
const MOCK_DOCUMENT_MODE: PluginEditorMode = "readonly";
const MOCK_DOCUMENT_BLOB_ID = "0".repeat(32);

export interface MockEditorOptions {
  /** 浏览器 mock 下 `editor.readDocument()` 返回的文本内容。 */
  editorDocumentText?: string;
  editorDocumentName?: string;
  editorMode?: PluginEditorMode;
  /** 浏览器 mock 下每次 `editor.saveDocument()` 写入的内容，便于插件自测。 */
  onEditorSave?: (bytes: Uint8Array) => void;
}

/** 浏览器 mock：用 object URL 代替宿主签发的 blob src；宿主行为以 Rust 实现为准。 */
export function createMockEditorApi(options: MockEditorOptions): { editor: PluginEditorApi } {
  const editor: PluginEditorApi = {
    readDocument: async (): Promise<PluginEditorDocument> => {
      const text = options.editorDocumentText ?? "";
      const source = new Blob([text], { type: MOCK_DOCUMENT_MEDIA_TYPE });
      const displayName = options.editorDocumentName ?? MOCK_DOCUMENT_NAME;
      return {
        document: {
          blob_id: MOCK_DOCUMENT_BLOB_ID,
          src: URL.createObjectURL(source),
          media_type: MOCK_DOCUMENT_MEDIA_TYPE,
          size_bytes: source.size,
          filename: displayName,
          created_at: Date.now(),
        },
        display_name: displayName,
        mode: options.editorMode ?? MOCK_DOCUMENT_MODE,
      };
    },
    saveDocument: async (content): Promise<PluginEditorSaveResult> => {
      const bytes = new Uint8Array(await new Blob([content]).arrayBuffer());
      options.onEditorSave?.(bytes);
      return { saved: true, size_bytes: bytes.length };
    },
    // mock 没有宿主保存按钮，监听永不触发。
    onSaveRequested: () => () => undefined,
  };
  return { editor };
}
