import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";

const { pickKnowledgeBasePathMock } = vi.hoisted(() => ({
  pickKnowledgeBasePathMock: vi.fn(),
}));

vi.mock("../chrome/CustomTitlebar", () => ({
  CustomTitlebar: () => <div data-testid="titlebar" />,
}));

vi.mock("../../platform/dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/dialog")>();
  return { ...actual, pickKnowledgeBasePath: pickKnowledgeBasePathMock };
});

vi.mock("../../stores/tapDataStore", () => ({
  useTapDataStore: { getState: () => ({ load: vi.fn(), registerProfile: vi.fn() }) },
}));

import { useConfigStore } from "../../stores/configStore";
import type { UserConfig } from "../../stores/configWire";
import { OnboardingWizard } from "./OnboardingWizard";

const ACCOUNT_DEFAULT = "C:\\data\\tenants\\t\\users\\u\\KnowledgeBase";
const LEGACY = "C:\\Users\\demo\\StablEdge\\KnowledgeBase";

function stubStore() {
  const saveConfig = vi.fn(() => Promise.resolve());
  useConfigStore.setState({
    config: {
      knowledgeBasePath: ACCOUNT_DEFAULT,
      knowledgeBaseExternal: false,
      legacySharedKbPath: LEGACY,
      legacySharedKbPresent: false,
      accessScope: "restricted",
      setupCompleted: false,
    } as UserConfig,
    saveConfig,
  } as never);
  return saveConfig;
}

async function finish(user: ReturnType<typeof userEvent.setup>) {
  // mac 分支多一步通知授权（StepNotification，保护清单 §51）：路径 → 范围 → 通知 → 确认。
  await user.click(screen.getByTestId("onboarding-next"));
  await user.click(screen.getByTestId("onboarding-next"));
  await user.click(screen.getByTestId("onboarding-next"));
  await user.click(screen.getByTestId("onboarding-finish"));
}

describe("OnboardingWizard 知识库路径", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    pickKnowledgeBasePathMock.mockReset();
  });

  it("保留宿主给的账号默认路径时原样保存，不补 StablEdge/KnowledgeBase", async () => {
    const saveConfig = stubStore();
    render(<OnboardingWizard />);
    await finish(userEvent.setup());

    await waitFor(() => expect(saveConfig).toHaveBeenCalled());
    expect(saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeBasePath: ACCOUNT_DEFAULT, setupCompleted: true }),
    );
  });

  it("浏览选中旧共享目录时拦下并提示，路径保持不变", async () => {
    stubStore();
    pickKnowledgeBasePathMock.mockResolvedValue(LEGACY);
    render(<OnboardingWizard />);

    await userEvent.setup().click(screen.getByRole("button", { name: "浏览" }));

    await screen.findByText(/是旧版所有账号共用的知识库目录/);
    expect(screen.getByTestId("onboarding-kb-path")).toHaveValue(ACCOUNT_DEFAULT);
  });

  it("手输的根目录补全后正好是旧共享目录时不保存", async () => {
    const saveConfig = stubStore();
    render(<OnboardingWizard />);
    const user = userEvent.setup();
    const input = screen.getByTestId("onboarding-kb-path");
    await user.clear(input);
    await user.type(input, "C:\\Users\\demo");
    await finish(user);

    await screen.findByText(/是旧版所有账号共用的知识库目录/);
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it("其他外部目录照常补全后保存", async () => {
    const saveConfig = stubStore();
    render(<OnboardingWizard />);
    const user = userEvent.setup();
    const input = screen.getByTestId("onboarding-kb-path");
    await user.clear(input);
    await user.type(input, "D:\\data");
    await finish(user);

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({ knowledgeBasePath: "D:\\data\\StablEdge\\KnowledgeBase" }),
      ),
    );
  });
});
