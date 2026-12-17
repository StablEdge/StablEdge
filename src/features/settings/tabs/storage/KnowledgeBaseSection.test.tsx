import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";

const { pickKnowledgeBasePathMock } = vi.hoisted(() => ({
  pickKnowledgeBasePathMock: vi.fn(),
}));

vi.mock("../../../../platform/dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../platform/dialog")>();
  return { ...actual, pickKnowledgeBasePath: pickKnowledgeBasePathMock };
});

import { useConfigStore } from "../../../../stores/configStore";
import type { UserConfig } from "../../../../stores/configWire";
import { KnowledgeBaseSection } from "./KnowledgeBaseSection";

const ACCOUNT_DEFAULT = "C:\\data\\tenants\\t\\users\\u\\KnowledgeBase";
const LEGACY = "C:\\Users\\demo\\StablEdge\\KnowledgeBase";

function stubStore() {
  const updateKbPath = vi.fn(() => Promise.resolve(null));
  useConfigStore.setState({
    config: {
      knowledgeBasePath: ACCOUNT_DEFAULT,
      knowledgeBaseAvailability: "available",
      knowledgeBaseExternal: false,
      legacySharedKbPath: LEGACY,
      legacySharedKbPresent: false,
    } as UserConfig,
    updateKbPath,
    loadConfig: vi.fn(() => Promise.resolve()),
  } as never);
  return updateKbPath;
}

describe("KnowledgeBaseSection 旧共享知识库预拦", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    pickKnowledgeBasePathMock.mockReset();
  });

  it("选中旧共享目录时提示换目录，不进入迁移确认", async () => {
    const updateKbPath = stubStore();
    const onResult = vi.fn();
    pickKnowledgeBasePathMock.mockResolvedValue(`${LEGACY.toLowerCase()}\\`);
    render(<KnowledgeBaseSection onResult={onResult} />);

    await userEvent.setup().click(screen.getByRole("button", { name: "更改" }));

    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith(expect.stringContaining("旧版所有账号共用")),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(updateKbPath).not.toHaveBeenCalled();
  });

  it("其他外部目录照常进入迁移确认", async () => {
    stubStore();
    const onResult = vi.fn();
    pickKnowledgeBasePathMock.mockResolvedValue("D:\\data\\StablEdge\\KnowledgeBase");
    render(<KnowledgeBaseSection onResult={onResult} />);

    await userEvent.setup().click(screen.getByRole("button", { name: "更改" }));

    await screen.findByRole("dialog");
    expect(onResult).not.toHaveBeenCalled();
  });
});
