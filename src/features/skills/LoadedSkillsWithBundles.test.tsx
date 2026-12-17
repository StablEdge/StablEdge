import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CATALOG_CARD_CELL_CLASS } from "../../components/Skills/catalogCardStyles";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { openBundleMenuItem } from "./__fixtures__/bundleFixtures";
import { ABILITY_CATALOG_GRID_CLASS } from "./AbilityCatalogPrimitives";
import { LoadedSkillsWithBundles } from "./LoadedSkillsWithBundles";
import { useBundleExpandStore } from "./useSkillBundles";

const platform = vi.hoisted(() => ({
  listSkillBundles: vi.fn(),
  setSkillBundleEnabled: vi.fn(),
  uninstallSkillBundle: vi.fn(),
  createSkillBundle: vi.fn(),
  addSkillBundleMembers: vi.fn(),
  renameSkillBundle: vi.fn(),
  removeSkillBundleMembers: vi.fn(),
  dissolveSkillBundle: vi.fn(),
}));

// 宿主合集接口在宿主分支上并行实现，这里整体模拟平台模块。
vi.mock("../../platform/skillInstall", () => ({
  ...platform,
  toSkillInstallError: (error: { message?: string }) => ({
    code: "X",
    message: error?.message ?? "",
    retryable: false,
  }),
}));
vi.mock("../skill-install", () => ({ useSkillRegistryRefresh: vi.fn() }));
vi.mock("./useSkillPresentations", () => ({ useSkillPresentations: () => new Map() }));
vi.mock("../enterprise-skills/OrphanedRegistrationsNotice", () => ({
  OrphanedRegistrationsNotice: () => null,
}));
vi.mock("./useSkillUninstall", () => ({ skillPublishedLevel: () => undefined }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

function skill(name: string, enabled = true): SkillInfo {
  return {
    name,
    uuid: `u-${name}`,
    description: `${name} desc`,
    version: "1.0.0",
    enabled,
    is_builtin: false,
    source_path: `/skills/${name}`,
    installed_at: 0,
    last_used_at: null,
    use_count: 0,
    source: "upload",
  };
}

const BUNDLE = {
  bundleId: "b-office",
  name: "office-kit",
  kind: "directory",
  sourceType: "local_directory",
  sourceRef: "",
  installedAt: 0,
  members: ["docx", "xlsx", "pptx", "csv"].map((n) => ({ skillUuid: `u-${n}`, skillName: n })),
  enabledCount: 3,
  memberCount: 4,
};

const SKILLS = [skill("docx"), skill("xlsx", false), skill("pptx"), skill("csv"), skill("pdf")];
const BUNDLE_SWITCH_NAME = /cli\.card\.toggle.*office-kit/;

function renderGrid(onSkillsChanged = vi.fn()) {
  render(
    <LoadedSkillsWithBundles
      skills={SKILLS}
      skillRegistrations={{ orphaned: [] } as never}
      onToggle={vi.fn()}
      onRequestUninstall={vi.fn()}
      onOpen={vi.fn()}
      onSkillsChanged={onSkillsChanged}
    />,
  );
  return onSkillsChanged;
}

describe("LoadedSkillsWithBundles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBundleExpandStore.setState({ expanded: {} });
    platform.listSkillBundles.mockResolvedValue([BUNDLE]);
  });

  it("合集默认折叠成堆叠卡片，散装 Skill 照旧显示", async () => {
    renderGrid();
    expect(await screen.findByText("office-kit")).toBeInTheDocument();
    expect(screen.getAllByTestId("stacked-card-layer").length).toBeGreaterThan(0);
    expect(screen.getByText(/bundle\.badge/)).toHaveTextContent('"count":4');
    expect(screen.getByTestId("bundle-partial-badge")).toHaveTextContent('"enabled":3');
    // 有意的交互变化：收起的合集卡不再列成员小标签（也没有「+N」），展开才看到成员。
    expect(screen.queryByText(/bundle\.more/)).toBeNull();
    for (const name of ["docx", "xlsx", "pptx", "csv"]) {
      expect(screen.queryByText(name)).toBeNull();
    }
    expect(screen.getByText("pdf")).toBeInTheDocument();
    expect(screen.queryByTestId("bundle-expanded-row")).toBeNull();
    expect(screen.getByRole("img", { name: "bundle.expand" })).toHaveAttribute(
      "title",
      "bundle.expand",
    );
    expect(screen.queryByText("bundle.expand")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "office-kit" }));
    const row = screen.getByTestId("bundle-expanded-row");
    for (const name of ["docx", "xlsx", "pptx", "csv"]) {
      expect(within(row).getByText(name)).toBeInTheDocument();
    }
    expect(screen.getByRole("img", { name: "bundle.collapse" })).toHaveAttribute(
      "title",
      "bundle.collapse",
    );
  });

  it("点开后整行列出成员，展开状态在本次会话里记住", async () => {
    renderGrid();
    fireEvent.click(await screen.findByRole("button", { name: "office-kit" }));
    const row = screen.getByTestId("bundle-expanded-row");
    expect(within(row).getByText("csv")).toBeInTheDocument();
    expect(useBundleExpandStore.getState().expanded["b-office"]).toBe(true);
  });

  it("布局：散装卡、合集卡（含堆叠壳主卡层）与成员卡都包一层网格格子，同排等高", async () => {
    renderGrid();
    await screen.findByText("office-kit");
    const cell = CATALOG_CARD_CELL_CLASS.split(" ");
    expect(screen.getByTestId("loaded-skill-pdf")).toHaveClass(...cell);
    const bundleCard = screen.getByTestId("bundle-card-b-office");
    expect(bundleCard).toHaveClass(...cell);
    expect(bundleCard.firstElementChild).toHaveClass("relative", ...cell);
    expect(screen.getByRole("button", { name: "office-kit" }).parentElement).toHaveClass(
      "relative",
      ...cell,
    );

    fireEvent.click(screen.getByRole("button", { name: "office-kit" }));
    const member = within(screen.getByTestId("bundle-expanded-row")).getByTestId(
      "loaded-skill-csv",
    );
    expect(member).toHaveClass(...cell);
    // 成员卡直接是网格项，不再多包一层无样式的 div。
    expect(member.parentElement?.className).toBe(ABILITY_CATALOG_GRID_CLASS);
  });

  it("部分启用时开关为关，点一下整组启用，完成后重读列表", async () => {
    platform.setSkillBundleEnabled.mockResolvedValue(BUNDLE);
    const onSkillsChanged = renderGrid();
    const toggle = await screen.findByRole("switch", { name: BUNDLE_SWITCH_NAME });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(platform.setSkillBundleEnabled).toHaveBeenCalledWith("b-office", true),
    );
    await waitFor(() => expect(onSkillsChanged).toHaveBeenCalled());
    expect(platform.listSkillBundles).toHaveBeenCalledTimes(2);
  });

  it("卸载合集先二次确认并列出成员名", async () => {
    platform.uninstallSkillBundle.mockResolvedValue(undefined);
    renderGrid();
    await screen.findByText("office-kit");
    await openBundleMenuItem(0, "bundle.uninstall");
    const dialog = screen.getByRole("dialog");
    for (const name of ["docx", "xlsx", "pptx", "csv"]) {
      expect(within(dialog).getByText(name)).toBeInTheDocument();
    }
    expect(platform.uninstallSkillBundle).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByText("uninstall.confirm"));
    });
    expect(platform.uninstallSkillBundle).toHaveBeenCalledWith("b-office");
  });

  it("整组操作失败时给出错误提示", async () => {
    platform.setSkillBundleEnabled.mockRejectedValue({ message: "boom" });
    renderGrid();
    fireEvent.click(await screen.findByRole("switch", { name: BUNDLE_SWITCH_NAME }));
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
  });
});
