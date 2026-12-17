import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** 网盘优化清单 U1 / U2 / U3 / U4 / U5 / U6 / E1 / A2 的界面回归。 */
const storage = vi.hoisted(() => ({
  listFolders: vi.fn(),
  listObjects: vi.fn(),
  createFolder: vi.fn(),
  uploadFile: vi.fn(),
  replaceFile: vi.fn(),
  deleteFile: vi.fn(),
  setVisibility: vi.fn(),
  getContent: vi.fn(),
}));
const docsApi = vi.hoisted(() => ({ rename: vi.fn() }));
const translate = vi.hoisted(() => (key: string) => key);

vi.mock("../../api/storageDocumentsApi", () => ({ renameDocument: docsApi.rename }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));

vi.mock("../../api/storageApi", async () => {
  const errors =
    await vi.importActual<typeof import("../../api/storageErrors")>("../../api/storageErrors");
  return {
    StorageApiError: errors.StorageApiError,
    listStorageFolders: storage.listFolders,
    listStorageObjects: storage.listObjects,
    createStorageFolder: storage.createFolder,
    uploadStorageFile: storage.uploadFile,
    replaceStorageFile: storage.replaceFile,
    deleteStorageFile: storage.deleteFile,
    setStorageObjectVisibility: storage.setVisibility,
    getStorageObjectContent: storage.getContent,
  };
});

import { StorageApiError } from "../../api/storageApi";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { CloudKnowledgeView } from "./CloudKnowledgeView";

const WRITABLE = {
  can_view: true,
  can_upload: true,
  can_create_folder: true,
  can_update: true,
  can_delete: true,
  can_set_visibility: true,
  read_only: false,
};

function root(uuid: string, name: string, folderCode = "company_knowledge") {
  return {
    uuid,
    name,
    folder_code: folderCode,
    folder_scope: "company",
    parent_uuid: null,
    sort_order: 10,
    capabilities: WRITABLE,
  };
}

function object(uuid: string, name: string, kind: "file" | "folder" | "doc" = "file") {
  return {
    uuid,
    name,
    object_kind: kind,
    parent_uuid: "root-1",
    is_dir: kind === "folder",
    size_bytes: 10,
    visibility: "private",
    capabilities: WRITABLE,
  };
}

function page(items: unknown[], total = items.length) {
  return { items, total, page: 1, page_size: 100 };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function openRoot(name = "企业知识库") {
  fireEvent.click(await screen.findByRole("button", { name }));
}

describe("CloudKnowledgeView 网盘交互", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiPreferences.setState({ values: {} });
    storage.listFolders.mockResolvedValue([root("root-1", "企业知识库")]);
    storage.listObjects.mockResolvedValue(page([]));
    storage.deleteFile.mockResolvedValue(undefined);
    storage.createFolder.mockResolvedValue(object("folder-new", "新目录", "folder"));
  });

  it("删除前必须二次确认，取消不调用接口", async () => {
    storage.listObjects.mockResolvedValue(page([object("file-1", "plan.pdf")]));
    render(<CloudKnowledgeView />);
    await openRoot();

    fireEvent.contextMenu(await screen.findByText("plan.pdf"));
    fireEvent.click(await screen.findByRole("button", { name: "action.delete" }));
    expect(await screen.findByText("cloud.delete.confirmMessage")).toBeInTheDocument();
    expect(storage.deleteFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "action.cancel" }));
    await waitFor(() =>
      expect(screen.queryByText("cloud.delete.confirmMessage")).not.toBeInTheDocument(),
    );
    expect(storage.deleteFile).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByText("plan.pdf"));
    fireEvent.click(await screen.findByRole("button", { name: "action.delete" }));
    const callsBefore = storage.listObjects.mock.calls.length;
    fireEvent.click(await screen.findByRole("button", { name: "action.delete" }));
    await waitFor(() => expect(storage.deleteFile).toHaveBeenCalledWith("file-1"));
    await waitFor(() => expect(storage.listObjects.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("doc 对象同样按 capabilities 提供删除与开放范围入口", async () => {
    storage.listObjects.mockResolvedValue(page([object("doc-1", "周报", "doc")]));
    render(<CloudKnowledgeView />);
    await openRoot();

    fireEvent.contextMenu(await screen.findByText("周报"));
    expect(await screen.findByRole("button", { name: "action.delete" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "cloud.visibility.makePublic" })).toBeInTheDocument();
  });

  it("快速切换目录时丢弃先发后到的旧响应", async () => {
    storage.listFolders.mockResolvedValue([
      root("root-1", "企业知识库"),
      root("root-2", "研发知识库", "department_knowledge"),
    ]);
    const slow = deferred<ReturnType<typeof page>>();
    const fast = deferred<ReturnType<typeof page>>();
    storage.listObjects.mockImplementation((parent: string) =>
      parent === "root-1" ? slow.promise : fast.promise,
    );
    render(<CloudKnowledgeView />);
    await openRoot("企业知识库");
    await openRoot("研发知识库");

    await act(async () => fast.resolve(page([object("file-b", "b.txt")])));
    await act(async () => slow.resolve(page([object("file-a", "a.txt")])));

    expect(await screen.findByText("b.txt")).toBeInTheDocument();
    expect(screen.queryByText("a.txt")).not.toBeInTheDocument();
  });

  it("多文件上传中单个失败不打断后续文件，结束后刷新并汇总失败项", async () => {
    storage.uploadFile
      .mockRejectedValueOnce(new StorageApiError(422, 422, "bad file"))
      .mockResolvedValueOnce({ status: "completed" });
    const { container } = render(<CloudKnowledgeView />);
    await openRoot();
    await waitFor(() => expect(storage.listObjects).toHaveBeenCalledWith("root-1", 1, 100));
    const callsBefore = storage.listObjects.mock.calls.length;

    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    const files = [new File(["a"], "a.txt"), new File(["b"], "b.txt")];
    fireEvent.change(input as HTMLInputElement, { target: { files } });

    expect(await screen.findByText("cloud.upload.partialFailed")).toBeInTheDocument();
    expect(storage.uploadFile).toHaveBeenCalledTimes(2);
    expect(storage.uploadFile.mock.calls[1][0]).toBe(files[1]);
    expect(storage.listObjects.mock.calls.length).toBeGreaterThan(callsBefore);
  });

  it("替换文件内容：成功后刷新列表，失败时横幅显示分类文案", async () => {
    storage.listObjects.mockResolvedValue(page([object("file-1", "plan.pdf")]));
    storage.replaceFile
      .mockResolvedValueOnce(object("file-1", "plan.pdf"))
      .mockRejectedValueOnce(new StorageApiError(422, 422, "extension mismatch"));
    render(<CloudKnowledgeView />);
    await openRoot();
    const input = screen.getByTestId("cloud-replace-input");

    fireEvent.contextMenu(await screen.findByText("plan.pdf"));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.replace.action" }));
    const callsBefore = storage.listObjects.mock.calls.length;
    const next = new File(["v2"], "plan.pdf");
    fireEvent.change(input, { target: { files: [next] } });
    await waitFor(() => expect(storage.replaceFile).toHaveBeenCalledWith("file-1", next));
    await waitFor(() => expect(storage.listObjects.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText("plan.pdf"));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.replace.action" }));
    fireEvent.change(input, { target: { files: [new File(["x"], "plan.docx")] } });
    expect(await screen.findByText("cloud.error.validation")).toBeInTheDocument();
    expect(storage.replaceFile).toHaveBeenCalledTimes(2);
  });

  it("doc 对象不提供文件替换入口（正文替换走 update_content）", async () => {
    storage.listObjects.mockResolvedValue(page([object("doc-1", "周报", "doc")]));
    render(<CloudKnowledgeView />);
    await openRoot();
    fireEvent.contextMenu(await screen.findByText("周报"));
    expect(await screen.findByRole("button", { name: "action.delete" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "cloud.replace.action" })).not.toBeInTheDocument();
  });

  it("删除末页最后一项后页码收回到有效范围", async () => {
    storage.listObjects
      .mockResolvedValueOnce(page([object("file-1", "first.txt")], 150))
      .mockResolvedValueOnce(page([], 100))
      .mockResolvedValue(page([object("file-1", "first.txt")], 100));
    render(<CloudKnowledgeView />);
    await openRoot();

    const label = await screen.findByText("cloud.pagination");
    fireEvent.click(label.nextElementSibling as HTMLElement);
    await waitFor(() => expect(storage.listObjects).toHaveBeenCalledWith("root-1", 2, 100));
    await waitFor(() => expect(storage.listObjects).toHaveBeenLastCalledWith("root-1", 1, 100));
    expect(await screen.findByText("first.txt")).toBeInTheDocument();
  });

  it("目录树只请求 folder，加载失败时上报横幅并保持可重试", async () => {
    storage.listObjects.mockImplementation(async (_parent, _page, _size, kind?: string) => {
      if (kind === "folder") throw new StorageApiError(404, 404, "gone");
      return page([]);
    });
    render(<CloudKnowledgeView />);
    fireEvent.click(await screen.findByRole("button", { name: "cloud.tree.expand" }));

    await waitFor(() =>
      expect(storage.listObjects).toHaveBeenCalledWith("root-1", 1, 100, "folder"),
    );
    expect(await screen.findByText("cloud.error.notFound")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "cloud.tree.expand" })).toBeInTheDocument();
  });

  it("新建目录后只重新加载父节点的子目录", async () => {
    render(<CloudKnowledgeView />);
    fireEvent.contextMenu(await screen.findByText("企业知识库"));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.createFolder.title" }));
    fireEvent.change(screen.getByPlaceholderText("cloud.createFolder.placeholder"), {
      target: { value: "新目录" },
    });
    fireEvent.click(screen.getByRole("button", { name: "files.menu.confirm" }));

    await waitFor(() => expect(storage.createFolder).toHaveBeenCalledWith("root-1", "新目录"));
    await waitFor(() =>
      expect(storage.listObjects).toHaveBeenCalledWith("root-1", 1, 100, "folder"),
    );
    expect(screen.getByRole("button", { name: "企业知识库" })).toBeInTheDocument();
  });

  it("目录按 can_update 提供重命名，带 updated_at 前提；文件不提供", async () => {
    const folder = { ...object("folder-1", "资料", "folder"), updated_at: "t-1" };
    const locked = {
      ...object("folder-2", "系统目录", "folder"),
      capabilities: { ...WRITABLE, can_update: false },
    };
    storage.listObjects.mockResolvedValue(page([folder, locked, object("file-1", "plan.pdf")]));
    docsApi.rename.mockResolvedValue({ ...folder, name: "新资料" });
    render(<CloudKnowledgeView />);
    await openRoot();

    fireEvent.contextMenu(await screen.findByText("plan.pdf"));
    await screen.findByRole("button", { name: "action.delete" });
    expect(screen.queryByRole("button", { name: "cloud.rename.action" })).toBeNull();

    fireEvent.contextMenu(screen.getByText("系统目录"));
    await screen.findByRole("button", { name: "action.move" });
    expect(screen.queryByRole("button", { name: "cloud.rename.action" })).toBeNull();

    fireEvent.contextMenu(screen.getByText("资料"));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.rename.action" }));
    const input = await screen.findByDisplayValue("资料");
    fireEvent.change(input, { target: { value: "新资料" } });
    fireEvent.click(screen.getByRole("button", { name: "files.menu.confirm" }));
    await waitFor(() => expect(docsApi.rename).toHaveBeenCalledWith("folder-1", "新资料", "t-1"));
  });

  it("目录改名 403 提示系统目录或非创建人不能改名", async () => {
    storage.listObjects.mockResolvedValue(page([object("folder-1", "资料", "folder")]));
    docsApi.rename.mockRejectedValue(new StorageApiError(403, 403, "system"));
    render(<CloudKnowledgeView />);
    await openRoot();
    fireEvent.contextMenu(await screen.findByText("资料"));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.rename.action" }));
    fireEvent.change(await screen.findByDisplayValue("资料"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "files.menu.confirm" }));
    expect(await screen.findByText("cloud.error.renameForbidden")).toBeInTheDocument();
  });

  it("上传中显示取消按钮；取消后中止请求、不再上传后续文件且不算失败", async () => {
    let seen: AbortSignal | undefined;
    storage.uploadFile.mockImplementation(
      (_file: File, _parent: string, _progress: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          seen = signal;
          signal.addEventListener("abort", () =>
            reject(new StorageApiError(0, 0, "cancelled", "upload_cancelled")),
          );
        }),
    );
    const { container } = render(<CloudKnowledgeView />);
    await openRoot();
    await waitFor(() => expect(storage.listObjects).toHaveBeenCalledWith("root-1", 1, 100));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(input as HTMLInputElement, {
      target: { files: [new File(["a"], "a.txt"), new File(["b"], "b.txt")] },
    });

    const cancel = await screen.findByTitle("cloud.upload.cancel");
    expect(seen).toBeInstanceOf(AbortSignal);
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByTitle("cloud.upload.cancel")).toBeNull());
    expect(seen?.aborted).toBe(true);
    expect(storage.uploadFile).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("cloud.upload.partialFailed")).toBeNull();
  });
});
