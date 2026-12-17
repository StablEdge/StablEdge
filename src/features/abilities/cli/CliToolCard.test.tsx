import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  CATALOG_SHRINK_CLASS,
  CATALOG_SINGLE_TRACK_CLASS,
  CATALOG_TRUNCATE_CLASS,
} from "../../../components/Skills/catalogCardStyles";
import { initI18n } from "../../../i18n";
import {
  LONG_UNBROKEN_LENGTH,
  LONG_UNBROKEN_NPX_SPEC,
  LONG_UNBROKEN_PATH,
  cliTool,
  npxTool,
} from "./__fixtures__/cliFixtures";
import { CliToolCard } from "./CliToolCard";
import { CLI_CARD_MENU, CLI_CARD_WRAPPER_CLASS, CLI_STATUS_TONE } from "./constants";

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

function renderCard(overrides: Parameters<typeof cliTool>[0] = {}, busy = false) {
  const handlers = { onToggle: vi.fn(), onMenu: vi.fn(), onOpen: vi.fn() };
  render(<CliToolCard tool={cliTool(overrides)} busy={busy} {...handlers} />);
  return handlers;
}

async function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: "gh 的更多操作" }));
  return screen.findByRole("menu");
}

function statusTone(label: string) {
  return screen.getByText(label).closest("[data-status-tone]")?.getAttribute("data-status-tone");
}

describe("CliToolCard", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("成功：显示名称、来源、已安装状态、版本、路径、用途与密钥变量名", () => {
    renderCard();
    const card = screen.getByTestId("cli-tool-card");
    expect(card).toHaveAttribute("data-tool-name", "gh");
    expect(screen.getByText("gh")).toBeTruthy();
    expect(screen.getByText("扫描发现")).toBeTruthy();
    expect(statusTone("已安装")).toBe("ok");
    expect(screen.getByText("版本：gh version 2.60.0")).toBeTruthy();
    expect(screen.getByText("C:\\Program Files\\GitHub CLI\\gh.exe")).toBeTruthy();
    expect(screen.getByText("GitHub 命令行")).toBeTruthy();
    expect(screen.getByTestId("cli-card-env").textContent).toBe("密钥变量：GH_TOKEN");
    const toggle = screen.getByRole("switch", { name: "启用或停用 gh" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).not.toBeDisabled();
  });

  it("成功：开关回调；菜单为编辑 / 重新检测 / 删除，各自回调", async () => {
    const { onToggle, onMenu } = renderCard();
    fireEvent.click(screen.getByRole("switch"));
    expect(onToggle).toHaveBeenCalledWith(false);
    await openMenu();
    const labels = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(labels).toEqual(["编辑", "重新检测", "删除"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "重新检测" }));
    expect(onMenu).toHaveBeenCalledWith(CLI_CARD_MENU.REDETECT);
  });

  it("交互：点卡片调 onOpen；点开关、⋯ 与菜单项不冒泡到卡片", async () => {
    const { onOpen, onToggle, onMenu } = renderCard();
    fireEvent.click(screen.getByRole("switch"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    expect(onMenu).toHaveBeenCalledWith(CLI_CARD_MENU.EDIT);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "gh" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("边界：未找到且未启用时开关禁用并给提示，状态为未找到", () => {
    const { onToggle } = renderCard({ status: "not_found", enabled: false, path: null });
    const toggle = screen.getByRole("switch");
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByText("未检测到已安装，无法启用")).toBeTruthy();
    expect(statusTone("未找到")).toBe("off");
    expect(screen.getByText("未找到可执行文件路径")).toBeTruthy();
  });

  it("边界：出错状态用危险色；未启用时也不能打开", () => {
    renderCard({ status: "error", enabled: false, version: null, summary: "" });
    expect(statusTone("出错")).toBe("bad");
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByText("版本：未知")).toBeTruthy();
    expect(screen.getByText("暂无用途说明")).toBeTruthy();
  });

  it("边界：已启用但后来未找到的条目仍可关掉；无密钥变量时不显示该行", () => {
    const { onToggle } = renderCard({ status: "not_found", secretEnvNames: [], source: "manual" });
    const toggle = screen.getByRole("switch");
    expect(toggle).not.toBeDisabled();
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("cli-card-env")).toBeNull();
    expect(screen.getByText("手动添加")).toBeTruthy();
  });

  it("布局：超长无断点路径不撑出网格列，路径单行省略、悬停看全文，徽章和开关留在卡内", () => {
    expect(LONG_UNBROKEN_PATH).toHaveLength(LONG_UNBROKEN_LENGTH);
    expect(LONG_UNBROKEN_PATH).not.toMatch(/\s/);
    const overrides = { name: "jq", path: LONG_UNBROKEN_PATH };
    const tool = cliTool(overrides);
    renderCard(overrides);

    const wrapper = screen.getByTestId("cli-tool-card");
    expect(wrapper.className).toBe(CLI_CARD_WRAPPER_CLASS);
    expect(wrapper).toHaveClass(CATALOG_SHRINK_CLASS, CATALOG_SINGLE_TRACK_CLASS);
    const card = wrapper.firstElementChild as HTMLElement;
    expect(card).toHaveClass(CATALOG_SHRINK_CLASS);
    expect(within(card).getByTestId("cli-card-details")).toHaveClass(CATALOG_SHRINK_CLASS);

    const path = within(card).getByTestId("cli-card-path");
    expect(path).toHaveClass(CATALOG_TRUNCATE_CLASS);
    expect(path).toHaveAttribute("title", LONG_UNBROKEN_PATH);
    expect(path.textContent).toBe(LONG_UNBROKEN_PATH);

    const badge = card.querySelector("[data-status-tone]");
    expect(badge).not.toBeNull();
    expect(badge).toHaveAttribute("data-status-tone", CLI_STATUS_TONE[tool.status]);
    expect(card).toContainElement(within(card).getByRole("switch"));
  });

  it("布局：npx 包写法超长也单行省略，悬停看全文", () => {
    render(
      <CliToolCard
        tool={npxTool({ npxSpec: LONG_UNBROKEN_NPX_SPEC })}
        busy={false}
        onToggle={vi.fn()}
        onMenu={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    const spec = screen.getByTestId("cli-card-npx-spec");
    expect(spec).toHaveClass(CATALOG_TRUNCATE_CLASS);
    expect(spec).toHaveAttribute("title", LONG_UNBROKEN_NPX_SPEC);
    expect(screen.getByTestId("cli-tool-card")).toContainElement(spec);
  });

  it("边界：装在内置运行时（旧位置）的条目提示重新安装到新位置，开关照常可用", () => {
    renderCard({ path: "C:\\Program Files\\StablEdge\\node\\tsc.cmd", inBundledRuntime: true });
    expect(screen.getByTestId("cli-card-legacy-location").textContent).toContain(
      "重新安装到新位置",
    );
    expect(screen.getByRole("switch")).not.toBeDisabled();
  });

  it("边界：旧登记表没有 inBundledRuntime 字段时不提示", () => {
    renderCard();
    expect(screen.queryByTestId("cli-card-legacy-location")).toBeNull();
  });

  it("边界：busy 时开关、重新检测与删除禁用，编辑仍可用", async () => {
    const { onMenu } = renderCard({}, true);
    expect(screen.getByRole("switch")).toBeDisabled();
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "重新检测" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "删除" })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    expect(onMenu).toHaveBeenCalledWith(CLI_CARD_MENU.EDIT);
  });
});
