import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { XMarkdown } from "@ant-design/x-markdown";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ detail: vi.fn(), download: vi.fn() }));
const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));
vi.mock("../../../api/storageDocumentContent", () => ({ getStorageObjectDetail: api.detail }));
vi.mock("./downloadCloudFile", () => ({ downloadCloudFile: api.download }));
vi.mock("../../../components/KnowledgeBase/CloudFilePreviewModal", () => ({
  CloudFilePreviewModal: ({ file }: { file: { name: string } }) => (
    <span data-testid="cloud-preview-modal">{file.name}</span>
  ),
}));
vi.mock("../../../platform/log", () => ({ logger: log }));

import { StorageApiError } from "../../../api/storageErrors";
import {
  markdownComponents,
  markdownDomPurifyConfig,
} from "../../../components/Chat/markdownConfig";
import { clearCloudObjectMetaCache } from "./cloudObjectMeta";
import { useCloudLocateStore } from "./cloudLocateStore";
import { registerCloudPreviewModal } from "./cloudPreviewModalSlot";
import { CLOUD_LINK_OBJECT_PREFIX } from "./constants";
import { installCloudFilePreview } from "./installCloudPreview";

const UUID = "0123456789abcdef0123456789abcdef";
const PARENT = "fedcba9876543210fedcba9876543210";
const LINK = `[报告.pdf](${CLOUD_LINK_OBJECT_PREFIX}${UUID})`;

const DETAIL = {
  uuid: UUID,
  name: "报告.pdf",
  object_kind: "file",
  parent_uuid: PARENT,
  is_dir: false,
  size_bytes: 2048,
  mime_type: "application/pdf",
  updated_at: "2026-10-30T08:00:00Z",
  visibility: "private",
  capabilities: { can_view: true, read_only: true },
};

function renderMarkdown(content: string) {
  return render(
    <XMarkdown
      content={content}
      components={markdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
    />,
  );
}

beforeEach(() => {
  clearCloudObjectMetaCache();
  api.detail.mockReset();
  api.download.mockReset();
  useCloudLocateStore.setState({ request: null });
  log.warn.mockClear();
  // 同 main.tsx：预览弹窗经登记槽注入（弹窗模块上面已 mock，用例与改注入前一致）。
  installCloudFilePreview();
});

describe("知识库云盘链接渲染", () => {
  it("单独成段：先显示文字，元数据到了换成卡片", async () => {
    let resolve: (value: typeof DETAIL) => void = () => {};
    api.detail.mockReturnValue(new Promise((r) => (resolve = r)));
    renderMarkdown(LINK);
    expect(screen.getByTestId("cloud-link-pending")).toHaveTextContent("报告.pdf");
    resolve(DETAIL);
    const card = await screen.findByTestId("cloud-file-card");
    expect(card).toHaveTextContent("报告.pdf");
    expect(card).toHaveTextContent("2.0 KB");
    expect(card).toHaveTextContent("PDF");
  });

  it("句中链接显示 chip，点击打开预览", async () => {
    api.detail.mockResolvedValue(DETAIL);
    renderMarkdown(`请看 ${LINK} 的第三节`);
    fireEvent.click(await screen.findByTestId("cloud-file-chip"));
    expect(screen.getByTestId("cloud-preview-modal")).toHaveTextContent("报告.pdf");
  });

  it("未注入预览弹窗时点 chip 不抛错、不弹窗，记一次 warn，链接照常显示", async () => {
    registerCloudPreviewModal(null);
    api.detail.mockResolvedValue(DETAIL);
    renderMarkdown(`请看 ${LINK} 的第三节`);
    const chip = await screen.findByTestId("cloud-file-chip");
    fireEvent.click(chip);
    fireEvent.click(chip);
    expect(screen.queryByTestId("cloud-preview-modal")).toBeNull();
    expect(chip).toHaveTextContent("报告.pdf");
    expect(log.warn).toHaveBeenCalledTimes(1);
    installCloudFilePreview();
    fireEvent.click(chip);
    expect(screen.getByTestId("cloud-preview-modal")).toHaveTextContent("报告.pdf");
  });

  it("卡片按钮：下载交给 downloadCloudFile，定位投递跨页请求", async () => {
    api.detail.mockResolvedValue(DETAIL);
    renderMarkdown(LINK);
    await screen.findByTestId("cloud-file-card");
    fireEvent.click(screen.getByRole("button", { name: "cloud.download.action" }));
    expect(api.download).toHaveBeenCalledWith(expect.objectContaining({ uuid: UUID }), "download");
    fireEvent.click(screen.getByRole("button", { name: "cloud.link.locate" }));
    expect(useCloudLocateStore.getState().request).toMatchObject({
      objectUuid: UUID,
      parentUuid: PARENT,
    });
  });

  it("同一文件在本页只取一次元数据", async () => {
    api.detail.mockResolvedValue(DETAIL);
    renderMarkdown(`${LINK}\n\n${LINK}`);
    await waitFor(() => expect(screen.getAllByTestId("cloud-file-card")).toHaveLength(2));
    expect(api.detail).toHaveBeenCalledTimes(1);
  });

  it("404 降级为「文件不可访问」，不提供重试", async () => {
    api.detail.mockRejectedValue(new StorageApiError(404, 404, "not found"));
    renderMarkdown(LINK);
    expect(await screen.findByTestId("cloud-link-inaccessible")).toHaveTextContent(
      "cloud.link.inaccessible",
    );
    expect(screen.queryByText("cloud.link.retry")).toBeNull();
  });

  it("离线时显示重试，重试成功后换成卡片", async () => {
    api.detail.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.detail.mockResolvedValueOnce(DETAIL);
    renderMarkdown(LINK);
    fireEvent.click(await screen.findByText("cloud.link.retry"));
    expect(await screen.findByTestId("cloud-file-card")).toBeInTheDocument();
    expect(api.detail).toHaveBeenCalledTimes(2);
  });

  it("uuid 非法时按普通文本处理，不请求元数据", () => {
    const { container } = renderMarkdown(`[坏链接](${CLOUD_LINK_OBJECT_PREFIX}not-a-uuid)`);
    expect(screen.getByText("坏链接")).toBeInTheDocument();
    expect(container.querySelector("a")).toBeNull();
    expect(api.detail).not.toHaveBeenCalled();
  });
});
