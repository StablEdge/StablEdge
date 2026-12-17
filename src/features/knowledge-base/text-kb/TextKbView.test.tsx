import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  listFolders: vi.fn(),
  listObjects: vi.fn(),
  createFolder: vi.fn(),
  deleteFile: vi.fn(),
}));
const docs = vi.hoisted(() => ({
  list: vi.fn(),
  search: vi.fn(),
  searchBlocks: vi.fn(),
  textPack: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  move: vi.fn(),
  update: vi.fn(),
  tree: vi.fn(),
  reorder: vi.fn(),
}));
const content = vi.hoisted(() => ({ markdown: vi.fn(), detail: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));
vi.mock("../../../api/storageApi", async () => {
  const errors = await vi.importActual<typeof import("../../../api/storageErrors")>(
    "../../../api/storageErrors",
  );
  return {
    StorageApiError: errors.StorageApiError,
    listStorageFolders: storage.listFolders,
    listStorageObjects: storage.listObjects,
    createStorageFolder: storage.createFolder,
    deleteStorageFile: storage.deleteFile,
  };
});
vi.mock("../../../api/storageDocumentsApi", () => ({
  listDocuments: docs.list,
  searchDocuments: docs.search,
  searchDocumentBlocks: docs.searchBlocks,
  getDocumentsTextPack: docs.textPack,
  createStorageDocument: docs.create,
  renameDocument: docs.rename,
  moveDocument: docs.move,
  updateDocumentContent: docs.update,
  getKnowledgeTree: docs.tree,
  reorderDocument: docs.reorder,
}));
vi.mock("../../../api/storageDocumentContent", () => ({
  getDocumentMarkdown: content.markdown,
  getStorageObjectDetail: content.detail,
}));

import { TextKbView } from "./TextKbView";

const FULL = {
  can_view: true,
  can_upload: true,
  can_create_folder: true,
  can_update: true,
  can_delete: true,
  can_set_visibility: false,
  read_only: false,
};
const READ_ONLY = {
  ...FULL,
  can_upload: false,
  can_create_folder: false,
  can_update: false,
  can_delete: false,
  read_only: true,
};

const ENTRY = {
  uuid: "entry-1",
  name: "个人知识库",
  folder_code: "personal_knowledge",
  folder_scope: "user",
  parent_uuid: null,
  sort_order: 1,
  capabilities: FULL,
};

function obj(
  uuid: string,
  name: string,
  kind: "folder" | "doc" | "file",
  parent: string,
  caps = FULL,
) {
  return {
    uuid,
    name,
    object_kind: kind,
    parent_uuid: parent,
    is_dir: kind === "folder",
    size_bytes: 0,
    updated_at: "2026-01-01T00:00:00Z",
    visibility: "private",
    capabilities: caps,
  };
}

const page = (items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 100 });
const MARKDOWN = "### 准备\n\n步骤一 **重点**\n\n#### 子节\n\n内容\n\n###### 段落标题\n\n尾\n";

function mockTree({ withContainer = true, docCaps = FULL } = {}) {
  storage.listObjects.mockImplementation(async (parent: string) => {
    if (parent === "entry-1") {
      return page(withContainer ? [obj("container", "文本知识库", "folder", "entry-1")] : []);
    }
    if (parent === "container") {
      return page([
        obj("kb-b", "产品手册", "folder", "container"),
        obj("kb-a", "API 文档", "folder", "container"),
      ]);
    }
    if (parent === "kb-a") {
      return page([
        obj("doc-1", "01 安装", "doc", "kb-a", docCaps),
        obj("file-1", "规格.pdf", "file", "kb-a"),
      ]);
    }
    return page([]);
  });
}

/** 知识库名也出现在搜索范围下拉里，只在目录树里找。 */
async function inTree(text: string) {
  return within(await screen.findByRole("tree")).findByText(text);
}

describe("TextKbView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom 没有实现滚动；用桩记录「跳到章节」是否发生。
    Element.prototype.scrollIntoView = vi.fn();
    storage.listFolders.mockResolvedValue([ENTRY]);
    docs.list.mockResolvedValue({
      items: [
        { object_uuid: "doc-1", index_status: "pending" },
        { object_uuid: "file-1", index_status: "failed" },
      ],
      total: 2,
      page: 1,
      page_size: 100,
    });
    content.markdown.mockResolvedValue(MARKDOWN);
    docs.tree.mockResolvedValue({ items: [], total: 0, truncated: false });
  });

  it("入口下还没有容器目录时显示空状态和新建入口", async () => {
    mockTree({ withContainer: false });
    render(<TextKbView />);
    expect(await screen.findByText("text.empty.noKb")).toBeInTheDocument();
    fireEvent.click(screen.getAllByText("text.action.newKb").at(-1) as HTMLElement);
    expect(await screen.findByText("text.dialog.createKbHint")).toBeInTheDocument();
  });

  it("目录树：知识库 → 文档，显示索引状态，上传文件只读", async () => {
    mockTree();
    render(<TextKbView />);
    fireEvent.click(await inTree("API 文档"));
    expect(await screen.findByText("01 安装")).toBeInTheDocument();
    expect(screen.getByText("规格.pdf")).toBeInTheDocument();
    expect(await screen.findByLabelText("text.status.pending")).toBeInTheDocument();
    expect(screen.getByLabelText("text.status.failed")).toBeInTheDocument();
    expect(screen.getByLabelText("text.tree.uploaded")).toBeInTheDocument();
    const fileRow = screen.getByText("规格.pdf").closest("[role=treeitem]") as HTMLElement;
    expect(within(fileRow).queryByLabelText("text.action.rename")).toBeNull();
  });

  it("打开文档：渲染正文而不是 Markdown 符号；章节目录不含六级标题", async () => {
    mockTree();
    render(<TextKbView />);
    fireEvent.click(await inTree("API 文档"));
    fireEvent.click(await screen.findByText("01 安装"));
    expect(await screen.findByText("重点")).toBeInTheDocument();
    expect(screen.queryByText(/###/)).toBeNull();
    fireEvent.click(screen.getByLabelText("text.tree.expand"));
    const tree = screen.getByRole("tree");
    expect(await within(tree).findByText("准备")).toBeInTheDocument();
    expect(within(tree).getByText("子节")).toBeInTheDocument();
    expect(within(tree).queryByText("段落标题")).toBeNull();
    expect(screen.getByText("text.doc.edit")).toBeInTheDocument();
  });

  it("没有编辑权限时不提供编辑入口", async () => {
    mockTree({ docCaps: READ_ONLY });
    render(<TextKbView />);
    fireEvent.click(await inTree("API 文档"));
    fireEvent.click(await screen.findByText("01 安装"));
    expect(await screen.findByText("text.doc.readOnly")).toBeInTheDocument();
    expect(screen.queryByText("text.doc.edit")).toBeNull();
  });

  it("搜索只保留文本知识库里的命中，点段落命中打开对应文档", async () => {
    mockTree();
    docs.search.mockResolvedValue({
      items: [
        { object_uuid: "doc-1", highlight: "<mark>安装</mark>步骤" },
        { object_uuid: "elsewhere", highlight: "网盘里的<mark>安装</mark>包" },
      ],
      total: 2,
      page: 1,
      page_size: 20,
    });
    docs.searchBlocks.mockResolvedValue({
      items: [
        { object_uuid: "doc-1", node_uuid: "n-1", heading_path: ["准备"], highlight: "步骤一" },
      ],
      total: 1,
      page: 1,
      page_size: 20,
    });
    render(<TextKbView />);
    await inTree("API 文档");
    const input = screen.getByLabelText("text.search.placeholder");
    fireEvent.change(input, { target: { value: "安装" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("text.search.documents")).toBeInTheDocument();
    expect(screen.queryByText("网盘里的")).toBeNull();
    expect(docs.search).toHaveBeenCalledWith(
      "安装",
      expect.objectContaining({ folderUuid: "entry-1" }),
    );
    fireEvent.click(screen.getByText("01 安装 / 准备"));
    await waitFor(() => expect(content.markdown).toHaveBeenCalledWith("doc-1"));
    expect(await screen.findByText("重点")).toBeInTheDocument();
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    const target = vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0] as HTMLElement;
    expect(target.textContent).toBe("准备");
  });

  it("知识库顺序沿用 op=tree，不按名称重排", async () => {
    mockTree();
    docs.tree.mockImplementation(async (folder: string) =>
      folder === "container"
        ? {
            items: [
              {
                object_uuid: "container",
                children: [{ object_uuid: "kb-b" }, { object_uuid: "kb-a" }],
              },
            ],
            total: 1,
            truncated: false,
          }
        : { items: [], total: 0, truncated: false },
    );
    render(<TextKbView />);
    await inTree("API 文档");
    const rows = within(screen.getByRole("tree")).getAllByRole("treeitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("产品手册"),
      expect.stringContaining("API 文档"),
    ]);
  });

  it("知识库改名入口按 can_update 显示，改名时带对象版本作为写入前提", async () => {
    storage.listObjects.mockImplementation(async (parent: string) => {
      if (parent === "entry-1") return page([obj("container", "文本知识库", "folder", "entry-1")]);
      if (parent === "container") {
        return page([
          obj("kb-a", "API 文档", "folder", "container"),
          obj("kb-r", "只读库", "folder", "container", READ_ONLY),
        ]);
      }
      return page([]);
    });
    docs.rename.mockResolvedValue({ name: "新名字", updated_at: "2026-02-01T00:00:00Z" });
    render(<TextKbView />);
    const readOnlyRow = (await inTree("只读库")).closest("[role=treeitem]") as HTMLElement;
    expect(within(readOnlyRow).queryByLabelText("text.action.renameKb")).toBeNull();
    const kbRow = (await inTree("API 文档")).closest("[role=treeitem]") as HTMLElement;
    fireEvent.click(within(kbRow).getByLabelText("text.action.renameKb"));
    expect(await screen.findByText("text.dialog.renameKbTitle")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("text.dialog.name"), { target: { value: "新名字" } });
    fireEvent.click(screen.getByText("text.dialog.confirm"));
    await waitFor(() =>
      expect(docs.rename).toHaveBeenCalledWith("kb-a", "新名字", "2026-01-01T00:00:00Z"),
    );
  });

  it("改名同名冲突提示「名称已存在」；系统目录 403 提示不能改名", async () => {
    mockTree();
    const { StorageApiError } = await import("../../../api/storageErrors");
    docs.rename.mockRejectedValueOnce(new StorageApiError(409, 409, "dup"));
    render(<TextKbView />);
    const kbRow = (await inTree("API 文档")).closest("[role=treeitem]") as HTMLElement;
    fireEvent.click(within(kbRow).getByLabelText("text.action.renameKb"));
    fireEvent.change(await screen.findByLabelText("text.dialog.name"), {
      target: { value: "产品手册" },
    });
    fireEvent.click(screen.getByText("text.dialog.confirm"));
    expect(await screen.findByText("cloud.error.nameConflict")).toBeInTheDocument();

    docs.rename.mockRejectedValueOnce(new StorageApiError(403, 403, "system"));
    fireEvent.click(screen.getByText("text.dialog.confirm"));
    expect(await screen.findByText("cloud.error.renameForbidden")).toBeInTheDocument();
  });

  it("全文索引被截断的文档显示提示", async () => {
    mockTree();
    docs.list.mockResolvedValue({
      items: [{ object_uuid: "doc-1", index_status: "ready", index_truncated: true }],
      total: 1,
      page: 1,
      page_size: 100,
    });
    render(<TextKbView />);
    fireEvent.click(await inTree("API 文档"));
    fireEvent.click(await screen.findByText("01 安装"));
    expect(await screen.findByText("text.doc.indexTruncated")).toBeInTheDocument();
  });

  it("拖动文档排序：位置已变化（409）时刷新目录并提示", async () => {
    mockTree();
    const { StorageApiError } = await import("../../../api/storageErrors");
    docs.reorder.mockRejectedValueOnce(new StorageApiError(4090, 409, "moved"));
    render(<TextKbView />);
    fireEvent.click(await inTree("API 文档"));
    const source = (await screen.findByText("01 安装")).closest("[role=treeitem]") as HTMLElement;
    const target = screen.getByText("规格.pdf").closest("[role=treeitem]") as HTMLElement;
    const listCalls = () => storage.listObjects.mock.calls.filter(([p]) => p === "kb-a").length;
    const before = listCalls();
    const original = document.elementFromPoint;
    document.elementFromPoint = vi.fn(() => target);
    try {
      fireEvent.pointerDown(source, { button: 0, clientX: 10, clientY: 10 });
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 10, clientY: 60 }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 10, clientY: 60 }));
    } finally {
      document.elementFromPoint = original;
    }
    await waitFor(() =>
      expect(docs.reorder).toHaveBeenCalledWith("doc-1", { afterUuid: "file-1" }),
    );
    expect(await screen.findByText("cloud.error.reorderMoved")).toBeInTheDocument();
    expect(listCalls()).toBeGreaterThan(before);
  });
});
