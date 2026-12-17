import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";

/**
 * 回归背景：`KBPanel` 历史实现把本地 KB 的所有失败（tree / search / upload /
 * delete）都塞进空 `catch`，注释写"sidecar not ready"。这掩盖了
 * `kb_db_path` 从未下发导致的 `SCOPE_NOT_PUSHED`——用户只会看到"知识库为
 * 空"，看不到任何线索。这里锁住：sidecar 尚未就绪时保持静默（启动期瞬
 * 态，不该吓用户），其余错误必须上屏且带上错误详情。
 */
const {
  sidecarApiCallMock,
  sidecarFetchMock,
  listStorageFoldersMock,
  listStorageObjectsMock,
  createStorageFolderMock,
  uploadStorageFileMock,
  deleteStorageFileMock,
  FakeSidecarNotReadyError,
} = vi.hoisted(() => {
  class FakeSidecarNotReadyError extends Error {
    constructor() {
      super("Sidecar 未就绪");
      this.name = "SidecarNotReadyError";
    }
  }
  return {
    sidecarApiCallMock: vi.fn(),
    sidecarFetchMock: vi.fn(),
    listStorageFoldersMock: vi.fn(),
    listStorageObjectsMock: vi.fn(),
    createStorageFolderMock: vi.fn(),
    uploadStorageFileMock: vi.fn(),
    deleteStorageFileMock: vi.fn(),
    FakeSidecarNotReadyError,
  };
});

vi.mock("./kbApi", () => ({
  sidecarApiCall: (...args: unknown[]) => sidecarApiCallMock(...args),
}));

vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: (...args: unknown[]) => sidecarFetchMock(...args),
  SidecarNotReadyError: FakeSidecarNotReadyError,
}));

vi.mock("../../api/client", () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({ folders: [], files: [] }),
    post: vi.fn(),
    del: vi.fn(),
    upload: vi.fn(),
  },
}));

vi.mock("../../api/storageApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/storageApi")>();
  return {
    ...actual,
    listStorageFolders: (...args: unknown[]) => listStorageFoldersMock(...args),
    listStorageObjects: (...args: unknown[]) => listStorageObjectsMock(...args),
    createStorageFolder: (...args: unknown[]) => createStorageFolderMock(...args),
    uploadStorageFile: (...args: unknown[]) => uploadStorageFileMock(...args),
    deleteStorageFile: (...args: unknown[]) => deleteStorageFileMock(...args),
  };
});

import { StorageApiError } from "../../api/storageApi";
import { KBPanel } from "./KBPanel";

const READ_ONLY_CAPABILITIES = {
  can_view: true,
  can_upload: false,
  can_create_folder: false,
  can_update: false,
  can_delete: false,
  can_set_visibility: false,
  read_only: true,
};

const WRITABLE_CAPABILITIES = {
  ...READ_ONLY_CAPABILITIES,
  can_upload: true,
  can_create_folder: true,
  read_only: false,
};

function resetCloudMocks() {
  listStorageFoldersMock.mockReset().mockResolvedValue([]);
  listStorageObjectsMock.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 100,
  });
  createStorageFolderMock.mockReset().mockResolvedValue({});
  uploadStorageFileMock.mockReset().mockResolvedValue({});
  deleteStorageFileMock.mockReset().mockResolvedValue(undefined);
}

describe("KBPanel 本地知识库错误可见性", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    sidecarApiCallMock.mockReset();
    sidecarFetchMock.mockReset();
    resetCloudMocks();
  });

  const switchToLocal = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByText("本地知识库"));
    return user;
  };

  it("sidecar 未就绪时保持静默，不弹错误横幅", async () => {
    sidecarApiCallMock.mockRejectedValue(new FakeSidecarNotReadyError());
    render(<KBPanel />);

    await switchToLocal();

    await waitFor(() => expect(sidecarApiCallMock).toHaveBeenCalled());
    expect(screen.queryByText("本地知识库不可用")).not.toBeInTheDocument();
  });

  it("scope 未推送等真实错误必须上屏并带上错误详情", async () => {
    sidecarApiCallMock.mockRejectedValue(new Error("SCOPE_NOT_PUSHED: kb_db_path required"));
    render(<KBPanel />);

    await switchToLocal();

    await screen.findByText("本地知识库不可用");
    expect(screen.getByText("SCOPE_NOT_PUSHED: kb_db_path required")).toBeInTheDocument();
  });

  it("树刷新成功后清掉此前的错误横幅", async () => {
    sidecarApiCallMock.mockRejectedValueOnce(new Error("boom"));
    render(<KBPanel />);
    await switchToLocal();
    await screen.findByText("本地知识库不可用");

    sidecarApiCallMock.mockResolvedValueOnce({ children: [] });
    // 上传成功路径会重新拉树；这里直接复用同一个 mock 走"重试即恢复"分支。
    sidecarFetchMock.mockResolvedValueOnce(undefined);
    const file = new File(["hello"], "note.md", { type: "text/markdown" });
    const input = document.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    await userEvent.setup().upload(input as HTMLInputElement, file);

    await waitFor(() => expect(screen.queryByText("本地知识库不可用")).not.toBeInTheDocument());
  });
});

/** 上传时间 2026-07-01 00:00:00 UTC，更新时间晚一天。 */
const CREATED_AT = 1782950400;
const UPDATED_AT = CREATED_AT + 86400;

const FILE_NODE = {
  path: "/notes.md",
  name: "notes.md",
  is_dir: false,
  parent_path: "/",
  depth: 1,
  file_type: ".md",
  size: 2048,
  chunk_count: 3,
  created_at: CREATED_AT,
  updated_at: UPDATED_AT,
};

/**
 * 回归背景：用户报告"没有细则，上传/更新时间、文件大小都没有，点击也无法
 * 查看全文或分块"。当时列表行只渲染文件名 + 分块数且没有任何点击行为，而
 * 后端的分块接口早已存在却从未被前端调用。
 */
describe("KBPanel 本地文件元信息与详情", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    sidecarApiCallMock.mockReset();
    sidecarFetchMock.mockReset();
    resetCloudMocks();
  });

  const renderWithTree = async () => {
    sidecarApiCallMock.mockResolvedValue({ path: "/", children: [FILE_NODE] });
    render(<KBPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByText("本地知识库"));
    await screen.findByText("notes.md");
    return user;
  };

  it("列表行显示文件大小与更新时间", async () => {
    await renderWithTree();

    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    // 具体格式随 locale 变化，只断言年份出现——避免把 Intl 的字段顺序写死。
    expect(screen.getByText(/2026/)).toBeInTheDocument();
  });

  it("点击文件名打开只读详情抽屉，展示元信息、全文与分块", async () => {
    const user = await renderWithTree();

    sidecarApiCallMock.mockResolvedValueOnce({
      node: FILE_NODE,
      chunks: [
        {
          chunk_id: "/notes.md#0",
          file_path: "/notes.md",
          chunk_index: 0,
          content: "first chunk body",
          start_line: 0,
          end_line: 12,
          token_count: 42,
        },
      ],
      text: "full document body",
      tokenizer: "tiktoken:cl100k_base",
    });

    await user.click(screen.getByRole("button", { name: "notes.md" }));

    await screen.findByRole("dialog");
    expect(sidecarApiCallMock).toHaveBeenLastCalledWith("/api/v1/kb/detail/notes.md");
    expect(screen.getByText("full document body")).toBeInTheDocument();
    expect(screen.getByText("tiktoken:cl100k_base")).toBeInTheDocument();
    // 只读语义必须写在界面上，否则用户会一直找"编辑"按钮。
    expect(screen.getByText(/只读/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "分块（1）" }));
    expect(screen.getByText("first chunk body")).toBeInTheDocument();
    expect(screen.getByText("42 个 token")).toBeInTheDocument();
  });

  it("目录行不可点击（没有详情可看）", async () => {
    sidecarApiCallMock.mockResolvedValue({
      path: "/",
      children: [{ ...FILE_NODE, path: "/docs", name: "docs", is_dir: true, chunk_count: 0 }],
    });
    render(<KBPanel />);
    await userEvent.setup().click(screen.getByText("本地知识库"));

    await screen.findByText("docs");
    expect(screen.queryByRole("button", { name: "docs" })).not.toBeInTheDocument();
  });
});

/**
 * 回归背景：三种检索模式此前恒返回空（从未建 FTS 索引 + 空 `except` 吞异常）。
 * 修好之后 hybrid 在 embedding 未配置时会降级成纯全文——这件事必须在 UI 上
 * 可见，否则用户拿着降级结果去怀疑知识库内容。
 */
describe("KBPanel 检索降级可见性", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    sidecarApiCallMock.mockReset();
    sidecarFetchMock.mockReset();
    resetCloudMocks();
  });

  const search = async (payload: unknown) => {
    sidecarApiCallMock.mockResolvedValue({ path: "/", children: [] });
    render(<KBPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByText("本地知识库"));

    sidecarApiCallMock.mockResolvedValueOnce(payload);
    await user.type(screen.getByPlaceholderText("搜索本地知识库..."), "vector{Enter}");
  };

  it("hybrid 降级为全文时显示提示横幅", async () => {
    await search({
      hits: [
        {
          chunk_id: "/a.md#0",
          file_path: "/a.md",
          chunk_index: 0,
          content: "hit body",
          start_line: 0,
          end_line: 3,
          token_count: 8,
        },
      ],
      mode_used: "fulltext",
      degraded_reason: "KB_SEMANTIC_UNAVAILABLE",
    });

    await screen.findByText(/语义检索不可用/);
    expect(screen.getByText("hit body")).toBeInTheDocument();
  });

  it("未降级时不显示提示横幅", async () => {
    await search({ hits: [], mode_used: "fulltext", degraded_reason: null });

    await screen.findByText("未找到结果");
    expect(screen.queryByText(/语义检索不可用/)).not.toBeInTheDocument();
  });
});

describe("KBPanel 云知识库 Storage 接入", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    sidecarApiCallMock.mockReset();
    sidecarFetchMock.mockReset();
    resetCloudMocks();
  });

  it("从 storage folders 加载入口并按 parent_uuid 浏览目录", async () => {
    listStorageFoldersMock.mockResolvedValue([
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
    listStorageObjectsMock.mockResolvedValue({
      items: [
        {
          uuid: "folder-1",
          name: "研发资料",
          object_kind: "folder",
          parent_uuid: "root-1",
          is_dir: true,
          size_bytes: 0,
          capabilities: READ_ONLY_CAPABILITIES,
        },
      ],
      total: 1,
      page: 1,
      page_size: 100,
    });
    render(<KBPanel />);

    await userEvent.setup().click(await screen.findByRole("button", { name: "企业知识库" }));

    await screen.findByRole("button", { name: "打开文件夹 研发资料" });
    expect(listStorageObjectsMock).toHaveBeenCalledWith("root-1", 1, 100);
  });

  it("云端接口失败时展示错误而不是伪装成空知识库", async () => {
    listStorageFoldersMock.mockRejectedValue(new StorageApiError(503, 503, "provider unavailable"));
    render(<KBPanel />);

    await screen.findByText("云知识库不可用");
    expect(screen.getByText("云存储服务暂时不可用，请稍后重试。")).toBeInTheDocument();
  });

  it("在选中的云目录上传文件并刷新列表", async () => {
    listStorageFoldersMock.mockResolvedValue([
      {
        uuid: "personal-root",
        name: "个人知识库",
        folder_code: "personal_knowledge",
        folder_scope: "user",
        parent_uuid: null,
        sort_order: 10,
        capabilities: WRITABLE_CAPABILITIES,
      },
    ]);
    render(<KBPanel />);
    const user = userEvent.setup();
    await waitFor(() =>
      expect(listStorageObjectsMock).toHaveBeenCalledWith("personal-root", 1, 100),
    );

    const input = document.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(["cloud"], "cloud.txt", { type: "text/plain" });
    await user.upload(input as HTMLInputElement, file);

    await waitFor(() =>
      expect(uploadStorageFileMock).toHaveBeenCalledWith(
        file,
        "personal-root",
        expect.any(Function),
        expect.any(AbortSignal),
      ),
    );
    expect(listStorageObjectsMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
