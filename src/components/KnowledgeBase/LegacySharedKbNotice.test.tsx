import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { STORAGE_KEY } from "../../platform/storage";
import { useConfigStore } from "../../stores/configStore";
import type { UserConfig } from "../../stores/configWire";
import { LegacySharedKbNotice } from "./LegacySharedKbNotice";

const LEGACY_PATH = "C:\\Users\\demo\\StablEdge\\KnowledgeBase";
const NOTICE_TEXT = /之前的资料仍在 C:\\Users\\demo\\StablEdge\\KnowledgeBase/;

function stubConfig(fields: Partial<UserConfig>) {
  useConfigStore.setState({
    config: {
      knowledgeBasePath: "C:\\data\\users\\abc\\KnowledgeBase",
      knowledgeBaseAvailability: "available",
      knowledgeBaseExternal: false,
      legacySharedKbPath: LEGACY_PATH,
      legacySharedKbPresent: true,
      ...fields,
    } as UserConfig,
  } as never);
}

describe("LegacySharedKbNotice 旧共享知识库一次性说明", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    scopedLocalStorage.removeItem(STORAGE_KEY.SE_KB_LEGACY_NOTICE_DISMISSED_V1);
  });

  it("账号默认路径且宿主报告旧目录非空时显示，路径取宿主返回值", () => {
    stubConfig({});
    render(<LegacySharedKbNotice />);

    expect(screen.getByText(NOTICE_TEXT)).toBeInTheDocument();
    expect(screen.getByText(/知识库已改为按账号存放/)).toBeInTheDocument();
  });

  it("关闭后不再显示，重新挂载也不显示", async () => {
    stubConfig({});
    const { unmount } = render(<LegacySharedKbNotice />);

    await userEvent.setup().click(screen.getByRole("button", { name: "关闭说明" }));
    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
    expect(scopedLocalStorage.getItem(STORAGE_KEY.SE_KB_LEGACY_NOTICE_DISMISSED_V1)).toBe("1");

    unmount();
    render(<LegacySharedKbNotice />);
    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });

  it("自选外部路径时不显示", () => {
    stubConfig({ knowledgeBasePath: "D:\\my-kb", knowledgeBaseExternal: true });
    render(<LegacySharedKbNotice />);

    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });

  it("宿主报告旧目录不存在或为空时不显示", () => {
    stubConfig({ legacySharedKbPresent: false });
    render(<LegacySharedKbNotice />);

    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });

  it("配置还没加载时不显示", () => {
    useConfigStore.setState({ config: null } as never);
    render(<LegacySharedKbNotice />);

    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });
});
