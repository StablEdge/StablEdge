/**
 * 文本知识库界面的端到端回归（阶段 5）：从知识库页出发，走完「打开 → 编辑 → 保存」「保存冲突 → 覆盖」
 * 「新建文档 → 打开」「删除已打开的文档」四条主路径。存储接口用内存里的目录树代替真实后端。
 */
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
// 与真实 i18next 一样返回稳定的 t：每次渲染换新函数会让依赖它的加载 effect 重跑、打断编辑。
const i18n = vi.hoisted(() => ({
  t: (key: string) => key,
  i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => i18n }));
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

import { StorageApiError } from "../../../api/storageErrors";
import { TextKbView } from "./TextKbView";

const CAPS = {
  can_view: true,
  can_upload: true,
  can_create_folder: true,
  can_update: true,
  can_delete: true,
  can_set_visibility: false,
  read_only: false,
};
const ENTRY = {
  uuid: "entry-1",
  name: "个人知识库",
  folder_code: "personal_knowledge",
  folder_scope: "user",
  parent_uuid: null,
  sort_order: 1,
  capabilities: CAPS,
};
const KB = "kb-a";
const DOC = "doc-1";
const DOC_NAME = "01 安装";
const ORIGINAL = "### 准备\n\n步骤一 **重点**\n\n尾\n";
const THEIRS = "### 准备\n\n别人改过的步骤\n\n尾\n";

function obj(uuid: string, name: string, kind: "folder" | "doc", parent: string) {
  return {
    uuid,
    name,
    object_kind: kind,
    parent_uuid: parent,
    is_dir: kind === "folder",
    size_bytes: 0,
    updated_at: "v1",
    visibility: "private",
    capabilities: CAPS,
  };
}

/** 内存里的目录树：父目录 uuid → 子对象；新建、删除直接改它，列目录时实时读取。 */
let children: Map<string, ReturnType<typeof obj>[]>;
let bodies: Map<string, string>;

const page = (items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 100 });

async function inTree(text: string) {
  return within(await screen.findByRole("tree")).findByText(text);
}

function rowOf(el: HTMLElement): HTMLElement {
  return el.closest("[role=treeitem]") as HTMLElement;
}

async function openDoc() {
  render(<TextKbView />);
  fireEvent.click(await inTree("API 文档"));
  fireEvent.click(await screen.findByText(DOC_NAME));
  expect(await screen.findByText("重点")).toBeInTheDocument();
}

async function editParagraph(text: string) {
  fireEvent.click(screen.getByText("text.doc.edit"));
  await screen.findByTestId("kb-block-editor");
  const paragraph = document.querySelectorAll<HTMLElement>(".kb-editable")[1];
  paragraph.textContent = text;
  fireEvent.input(paragraph);
}

describe("文本知识库主路径", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    children = new Map([
      ["entry-1", [obj("container", "文本知识库", "folder", "entry-1")]],
      ["container", [obj(KB, "API 文档", "folder", "container")]],
      [KB, [obj(DOC, DOC_NAME, "doc", KB)]],
    ]);
    bodies = new Map([[DOC, ORIGINAL]]);
    storage.listFolders.mockResolvedValue([ENTRY]);
    storage.listObjects.mockImplementation(async (parent: string) =>
      page(children.get(parent) ?? []),
    );
    docs.list.mockResolvedValue(page([]));
    docs.tree.mockResolvedValue({ items: [], total: 0, truncated: false });
    content.markdown.mockImplementation(async (uuid: string) => bodies.get(uuid) ?? "");
    content.detail.mockResolvedValue({ updated_at: "v1", content_updated_at: "c1" });
    docs.update.mockImplementation(async (uuid: string, markdown: string) => {
      bodies.set(uuid, markdown);
      return { updated_at: "v2", content_updated_at: "c2" };
    });
  });

  it("打开 → 编辑 → 完成：正文写回云端，回到阅读模式显示新内容", async () => {
    await openDoc();
    await editParagraph("步骤一 已更新");
    fireEvent.click(screen.getByText("text.doc.done"));

    await waitFor(() => expect(docs.update).toHaveBeenCalledOnce());
    const [uuid, saved, expected] = docs.update.mock.calls[0] as [string, string, string];
    expect(uuid).toBe(DOC);
    expect(saved).toBe("### 准备\n\n步骤一 已更新\n\n尾\n");
    // 写入前提是进入编辑时读到的 content_updated_at
    expect(expected).toBe("c1");
    expect(await screen.findByText("步骤一 已更新")).toBeInTheDocument();
    expect(screen.queryByTestId("kb-block-editor")).toBeNull();
    expect(screen.getByText("text.doc.edit")).toBeInTheDocument();
  });

  it("编辑期间别人改了正文：不写入，弹出冲突；选择覆盖后以我的版本保存", async () => {
    await openDoc();
    await editParagraph("我的步骤");
    bodies.set(DOC, THEIRS);
    content.detail.mockResolvedValue({ updated_at: "v-theirs", content_updated_at: "c-theirs" });
    docs.update.mockRejectedValueOnce(
      new StorageApiError(5502, 409, "stale", undefined, "STORAGE_VERSION_CONFLICT"),
    );
    fireEvent.click(screen.getByText("text.doc.done"));

    expect(await screen.findByText("text.conflict.title")).toBeInTheDocument();
    expect(screen.getByText("别人改过的步骤")).toBeInTheDocument();
    expect(docs.update).toHaveBeenCalledOnce();
    expect(bodies.get(DOC)).toBe(THEIRS);
    expect(screen.getByTestId("kb-block-editor")).toBeInTheDocument();

    fireEvent.click(screen.getByText("text.conflict.overwrite"));
    await waitFor(() => expect(docs.update).toHaveBeenCalledTimes(2));
    expect(docs.update.mock.calls[1]).toEqual([DOC, "### 准备\n\n我的步骤\n\n尾\n", "c-theirs"]);
    await waitFor(() => expect(screen.queryByText("text.conflict.title")).toBeNull());

    fireEvent.click(screen.getByText("text.doc.done"));
    await waitFor(() => expect(screen.queryByTestId("kb-block-editor")).toBeNull());
    expect(screen.getByText("我的步骤")).toBeInTheDocument();
    expect(docs.update).toHaveBeenCalledTimes(2);
  });

  it("新建文档：建在所选知识库里，建好后直接打开", async () => {
    docs.create.mockImplementation(async (parent: string, name: string, markdown: string) => {
      children.set(parent, [...(children.get(parent) ?? []), obj("doc-new", name, "doc", parent)]);
      bodies.set("doc-new", markdown);
      return { uuid: "doc-new", name };
    });
    render(<TextKbView />);
    const kbRow = rowOf(await inTree("API 文档"));
    fireEvent.click(within(kbRow).getByLabelText("text.action.newDoc"));
    fireEvent.change(await screen.findByLabelText("text.dialog.name"), {
      target: { value: "02 新文档" },
    });
    fireEvent.click(screen.getByText("text.dialog.confirm"));

    await waitFor(() => expect(docs.create).toHaveBeenCalledWith(KB, "02 新文档", ""));
    expect(await screen.findByRole("heading", { name: "02 新文档" })).toBeInTheDocument();
    expect(await screen.findByText("text.doc.empty")).toBeInTheDocument();
  });

  it("删除已打开的文档：从目录树移除，文档区关闭", async () => {
    storage.deleteFile.mockImplementation(async (uuid: string) => {
      children.set(
        KB,
        (children.get(KB) ?? []).filter((item) => item.uuid !== uuid),
      );
    });
    await openDoc();
    const docRow = rowOf(within(screen.getByRole("tree")).getByText(DOC_NAME));
    fireEvent.click(within(docRow).getByLabelText("text.action.delete"));
    expect(await screen.findByText("text.dialog.deleteBody")).toBeInTheDocument();
    const confirm = screen
      .getAllByText("text.action.delete")
      .find((el) => el.closest("button") && !docRow.contains(el)) as HTMLElement;
    fireEvent.click(confirm);

    await waitFor(() => expect(storage.deleteFile).toHaveBeenCalledWith(DOC));
    await waitFor(() => expect(within(screen.getByRole("tree")).queryByText(DOC_NAME)).toBeNull());
    expect(screen.queryByRole("region", { name: DOC_NAME })).toBeNull();
  });
});
