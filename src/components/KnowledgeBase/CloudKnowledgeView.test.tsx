import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  listFolders: vi.fn(),
  listObjects: vi.fn(),
  createFolder: vi.fn(),
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
  setVisibility: vi.fn(),
  getContent: vi.fn(),
}));
const translate = vi.hoisted(() => (key: string) => key);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));

vi.mock("../../api/storageApi", async () => {
  // 错误分类用 instanceof 判断，必须是真实的 StorageApiError。
  const errors =
    await vi.importActual<typeof import("../../api/storageErrors")>("../../api/storageErrors");
  return {
    StorageApiError: errors.StorageApiError,
    listStorageFolders: storage.listFolders,
    listStorageObjects: storage.listObjects,
    createStorageFolder: storage.createFolder,
    uploadStorageFile: storage.uploadFile,
    deleteStorageFile: storage.deleteFile,
    setStorageObjectVisibility: storage.setVisibility,
    getStorageObjectContent: storage.getContent,
  };
});

import { StorageApiError } from "../../api/storageApi";
import { readSplitterHitStart } from "../../shared/ui/__fixtures__/splitterHitProbe";
import { SPLITTER_BOUNDARY_AT_END } from "../../shared/ui/splitterMetrics";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { CloudKnowledgeView } from "./CloudKnowledgeView";

const READ_ONLY_CAPABILITIES = {
  can_view: true,
  can_upload: false,
  can_create_folder: false,
  can_update: false,
  can_delete: false,
  can_set_visibility: false,
  read_only: true,
};

describe("CloudKnowledgeView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiPreferences.setState({ values: {} });
    storage.listObjects.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100 });
    storage.setVisibility.mockResolvedValue({
      uuid: "file-1",
      visibility: "public",
      updated_at: "2026-08-21T23:50:00+08:00",
    });
    storage.getContent.mockResolvedValue(new Blob(["preview body"], { type: "text/plain" }));
  });

  it("将 5501 显示为企业未授权提示", async () => {
    storage.listFolders.mockRejectedValue(
      new StorageApiError(5501, 403, "storage permission required"),
    );

    render(<CloudKnowledgeView />);

    expect(await screen.findByText("cloud.error.permission")).toBeInTheDocument();
    expect(screen.queryByText("storage permission required")).not.toBeInTheDocument();
  });

  it("按服务端 capabilities 隐藏只读目录的写操作", async () => {
    storage.listFolders.mockResolvedValue([
      {
        uuid: "root-1",
        name: "企业知识库",
        folder_code: "company_knowledge",
        folder_scope: "company",
        parent_uuid: null,
        sort_order: 10,
        capabilities: READ_ONLY_CAPABILITIES,
      },
      {
        uuid: "department-1",
        name: "研发知识库",
        folder_code: "department_knowledge",
        folder_scope: "department",
        parent_uuid: "root-1",
        sort_order: 20,
        capabilities: READ_ONLY_CAPABILITIES,
      },
      {
        uuid: "personal-1",
        name: "我的个人知识库",
        folder_code: "personal_knowledge",
        folder_scope: "personal",
        parent_uuid: "department-1",
        sort_order: 30,
        capabilities: READ_ONLY_CAPABILITIES,
      },
    ]);
    const items = [
      {
        uuid: "folder-1",
        name: "归档",
        object_kind: "folder",
        parent_uuid: "root-1",
        is_dir: true,
        size_bytes: 0,
        capabilities: READ_ONLY_CAPABILITIES,
      },
      {
        uuid: "file-1",
        name: "readme.txt",
        object_kind: "file",
        parent_uuid: "root-1",
        is_dir: false,
        size_bytes: 10,
        capabilities: READ_ONLY_CAPABILITIES,
      },
    ];
    // 目录树只请求 object_kind=folder，按服务端语义过滤。
    storage.listObjects.mockImplementation(async (_parent, _page, _size, kind?: string) => {
      const matched = kind ? items.filter((item) => item.object_kind === kind) : items;
      return { items: matched, total: matched.length, page: 1, page_size: 100 };
    });

    render(<CloudKnowledgeView />);
    await screen.findByRole("button", { name: "企业知识库" });
    expect(await screen.findAllByText("研发知识库")).not.toHaveLength(0);
    expect(await screen.findAllByText("我的个人知识库")).not.toHaveLength(0);
    await waitFor(() => expect(storage.listObjects).toHaveBeenCalledWith("personal-1", 1, 100));
    fireEvent.click(await screen.findByRole("button", { name: "企业知识库" }));

    expect(await screen.findByText("cloud.readOnly")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("readme.txt")).toBeInTheDocument());
    expect(screen.getAllByRole("img", { name: "cloud.access.readOnly" })).not.toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "cloud.openFolder" }));
    await waitFor(() => expect(storage.listObjects).toHaveBeenLastCalledWith("folder-1", 1, 100));
    fireEvent.contextMenu(screen.getByText("readme.txt"));
    expect(screen.queryByTitle("action.newFolder")).not.toBeInTheDocument();
    expect(screen.queryByTitle("action.upload")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "action.delete" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "action.move" })).toBeDisabled();
  });

  it("仅按 can_set_visibility 为文件提供私有和企业公开切换", async () => {
    const writableCapabilities = {
      ...READ_ONLY_CAPABILITIES,
      can_update: true,
      can_set_visibility: true,
      read_only: false,
    };
    storage.listFolders.mockResolvedValue([
      {
        uuid: "root-1",
        name: "企业知识库",
        folder_code: "company_knowledge",
        folder_scope: "company",
        parent_uuid: null,
        sort_order: 10,
        capabilities: writableCapabilities,
      },
    ]);
    storage.listObjects.mockResolvedValue({
      items: [
        {
          uuid: "file-1",
          name: "plan.pdf",
          object_kind: "file",
          parent_uuid: "root-1",
          is_dir: false,
          size_bytes: 10,
          visibility: "private",
          capabilities: writableCapabilities,
        },
      ],
      total: 1,
      page: 1,
      page_size: 100,
    });

    render(<CloudKnowledgeView />);
    fireEvent.click(await screen.findByRole("button", { name: "企业知识库" }));
    fireEvent.contextMenu(await screen.findByText("plan.pdf"));
    expect(screen.queryByRole("img", { name: "cloud.access.readOnly" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "cloud.visibility.makePublic" }));

    await waitFor(() => expect(storage.setVisibility).toHaveBeenCalledWith("file-1", "public"));
  });

  it("点击文件图标后在模态窗中加载并查看文件", async () => {
    storage.listFolders.mockResolvedValue([
      {
        uuid: "root-1",
        name: "企业知识库",
        folder_code: "company_knowledge",
        folder_scope: "company",
        parent_uuid: null,
        sort_order: 10,
        capabilities: READ_ONLY_CAPABILITIES,
      },
    ]);
    storage.listObjects.mockResolvedValue({
      items: [
        {
          uuid: "file-1",
          name: "readme.md",
          object_kind: "file",
          parent_uuid: "root-1",
          is_dir: false,
          size_bytes: 12,
          mime_type: "text/markdown",
          created_by_user_uuid: "user-1",
          created_by: {
            user_uuid: "user-1",
            display_name: "张三",
          },
          visibility: "private",
          capabilities: READ_ONLY_CAPABILITIES,
        },
      ],
      total: 1,
      page: 1,
      page_size: 100,
    });

    render(<CloudKnowledgeView />);
    fireEvent.click(await screen.findByRole("button", { name: "企业知识库" }));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.preview.open" }));

    const dialog = await screen.findByRole("dialog");
    expect(await screen.findByText("preview body")).toBeInTheDocument();
    expect(within(dialog).getByText("张三")).toHaveAttribute("title", "user-1");
    expect(storage.getContent).toHaveBeenCalledWith("file-1");
    expect(screen.getAllByRole("button", { name: "cloud.preview.close" })).toHaveLength(1);
    expect(storage.getContent).toHaveBeenCalledTimes(1);
  });

  it("允许从左侧树的可写知识库右键新建目录", async () => {
    storage.listFolders.mockResolvedValue([
      {
        uuid: "root-1",
        name: "企业知识库",
        folder_code: "company_knowledge",
        folder_scope: "company",
        parent_uuid: null,
        sort_order: 10,
        capabilities: {
          ...READ_ONLY_CAPABILITIES,
          can_create_folder: true,
          read_only: false,
        },
      },
    ]);

    render(<CloudKnowledgeView />);
    fireEvent.contextMenu(await screen.findByText("企业知识库"));
    fireEvent.click(await screen.findByRole("button", { name: "cloud.createFolder.title" }));
    fireEvent.change(screen.getByPlaceholderText("cloud.createFolder.placeholder"), {
      target: { value: "项目资料" },
    });
    fireEvent.click(screen.getByRole("button", { name: "files.menu.confirm" }));

    await waitFor(() => expect(storage.createFolder).toHaveBeenCalledWith("root-1", "项目资料"));
  });

  it("恢复、拖拽并记忆知识库侧边栏宽度", () => {
    vi.useFakeTimers();
    useUiPreferences.setState({
      values: { "knowledgeBase.cloudTreeWidth": "312" },
    });
    storage.listFolders.mockResolvedValue([]);

    render(<CloudKnowledgeView />);
    const sidebar = screen.getByTestId("cloud-tree-sidebar");
    const resizer = screen.getByTestId("cloud-tree-resizer");
    expect(sidebar).toHaveStyle({ width: "312px" });
    // 热区从目录树右边缘向右伸，不盖住目录树贴边的滚动条。
    const hit = readSplitterHitStart(resizer);
    expect(hit.boundary).toBe(SPLITTER_BOUNDARY_AT_END);
    expect(hit.offsetRem).toBeGreaterThanOrEqual(0);

    fireEvent.pointerDown(resizer, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(resizer, { clientX: 148, pointerId: 1 });
    expect(sidebar).toHaveStyle({ width: "360px" });
    fireEvent.pointerUp(resizer, { clientX: 148, pointerId: 1 });

    expect(useUiPreferences.getState().values["knowledgeBase.cloudTreeWidth"]).toBe("360");
    vi.clearAllTimers();
    vi.useRealTimers();
  });
});
