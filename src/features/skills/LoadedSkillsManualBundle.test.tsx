import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { bundleOf, openBundleMenuItem, skill } from "./__fixtures__/bundleFixtures";
import { LoadedSkillsWithBundles } from "./LoadedSkillsWithBundles";
import { useLoadedSkillSelectionStore } from "./useLoadedSkillSelection";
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

const INSTALLED = bundleOf("b-dir", "office-kit", "directory", ["docx", "xlsx"]);
const MANUAL = bundleOf("b-man", "my-kit", "manual", ["md", "txt"]);
const SKILLS = [
  skill("docx"),
  skill("xlsx"),
  skill("md"),
  skill("txt"),
  skill("pdf"),
  skill("csv"),
  skill("market", "marketplace"),
];

function renderGrid(skills: SkillInfo[] = SKILLS) {
  const onOpen = vi.fn();
  render(
    <LoadedSkillsWithBundles
      skills={skills}
      skillRegistrations={{ orphaned: [] } as never}
      onToggle={vi.fn()}
      onRequestUninstall={vi.fn()}
      onOpen={onOpen}
      onSkillsChanged={vi.fn()}
    />,
  );
  return onOpen;
}

function card(name: string) {
  return screen.getByTestId(`loaded-skill-${name}`);
}

function ctrlClick(name: string) {
  fireEvent.click(within(card(name)).getByRole("button", { name }), { ctrlKey: true });
}

function expand(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

const originalElementFromPoint = document.elementFromPoint;

/** 按住某张卡拖过阈值，停在 `target` 上（不松手）。 */
function dragOver(from: string, target: HTMLElement) {
  const handle = within(card(from)).getByRole("button", { name: from });
  fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0 });
  document.elementFromPoint = vi.fn(() => target);
  fireEvent.pointerMove(window, { clientX: 40, clientY: 40 });
}

/** 松手；`thenClick` 模拟浏览器紧跟着派发的那次 click，然后等「刚拖完」标记复位。 */
async function drop(thenClick?: HTMLElement) {
  await act(async () => {
    fireEvent.pointerUp(window, { clientX: 40, clientY: 40 });
    if (thenClick) fireEvent.click(thenClick);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function area() {
  return card("pdf").closest<HTMLElement>("[data-loaded-skill-area]")!;
}

describe("LoadedSkillsWithBundles 手动合集", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBundleExpandStore.setState({ expanded: {} });
    useLoadedSkillSelectionStore.getState().clear();
    platform.listSkillBundles.mockResolvedValue([INSTALLED, MANUAL]);
  });
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  it("多选后右键「并入合集…」新建合集", async () => {
    platform.createSkillBundle.mockResolvedValue(MANUAL);
    renderGrid();
    await screen.findByText("office-kit");
    ctrlClick("pdf");
    ctrlClick("csv");
    expect(card("pdf").firstElementChild).toHaveAttribute("data-selected", "true");
    fireEvent.contextMenu(card("csv"));
    fireEvent.click(screen.getByRole("menuitem", { name: /bundle\.menu\.merge/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: " new-kit " } });
    await act(async () => {
      fireEvent.click(within(dialog).getByText("bundle.merge.confirm"));
    });
    expect(platform.createSkillBundle).toHaveBeenCalledWith("new-kit", ["u-pdf", "u-csv"]);
    await waitFor(() => expect(useLoadedSkillSelectionStore.getState().ids).toEqual([]));
  });

  it("并入已有合集时写清离开原合集（安装生成的合集额外说明）", async () => {
    platform.addSkillBundleMembers.mockResolvedValue(MANUAL);
    renderGrid();
    await screen.findByText("office-kit");
    expand("office-kit");
    fireEvent.contextMenu(card("docx"));
    fireEvent.click(screen.getByRole("menuitem", { name: /bundle\.menu\.merge/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: /my-kit/ }));
    const notice = within(dialog).getByTestId("bundle-leave-notice");
    expect(notice).toHaveTextContent('bundle.leave.notice:{"count":1,"name":"office-kit"}');
    expect(notice).toHaveTextContent("bundle.leave.installed");
    await act(async () => {
      fireEvent.click(within(dialog).getByText("bundle.merge.confirm"));
    });
    expect(platform.addSkillBundleMembers).toHaveBeenCalledWith("b-man", ["u-docx"]);
  });

  it("宿主拒绝并入（如 Skill 已不存在）时弹窗里显示错误、不关闭", async () => {
    platform.createSkillBundle.mockRejectedValue({ message: "Skill 不存在" });
    renderGrid();
    await screen.findByText("office-kit");
    fireEvent.contextMenu(card("pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: /bundle\.menu\.merge/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "kit" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByText("bundle.merge.confirm"));
    });
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent("Skill 不存在");
  });

  it("任何来源的 Skill 都能多选、右键并入合集", async () => {
    renderGrid();
    await screen.findByText("office-kit");
    ctrlClick("market");
    expect(useLoadedSkillSelectionStore.getState().ids).toEqual(["u-market"]);
    fireEvent.contextMenu(card("market"));
    expect(screen.getByRole("menuitem", { name: /bundle\.menu\.merge/ })).toBeInTheDocument();
  });

  it("Ctrl / ⌘ + 点击绝不落回普通点击：没有 uuid 的卡不打开详情，合集卡不展开", async () => {
    // 显式传 undefined 会落回默认参数，必须展开后再清掉 uuid。
    const onOpen = renderGrid([...SKILLS, { ...skill("orphan"), uuid: undefined }]);
    await screen.findByText("office-kit");
    ctrlClick("orphan");
    expect(onOpen).not.toHaveBeenCalled();
    expect(useLoadedSkillSelectionStore.getState().ids).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "office-kit" }), { ctrlKey: true });
    expect(screen.queryByTestId("bundle-expanded-row")).toBeNull();
  });

  it("常驻「新建合集」按钮：预先勾上当前多选，还能再挑别的", async () => {
    platform.createSkillBundle.mockResolvedValue(MANUAL);
    renderGrid();
    await screen.findByText("office-kit");
    ctrlClick("pdf");
    fireEvent.click(screen.getByTestId("bundle-create-button"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("checkbox", { name: "pdf" })).toBeChecked();
    expect(within(dialog).getByTestId("bundle-create-confirm")).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "market" }));
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "kit" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId("bundle-create-confirm"));
    });
    expect(platform.createSkillBundle).toHaveBeenCalledWith("kit", ["u-pdf", "u-market"]);
  });

  it("卡片拖到散装卡上：高亮目标，松手弹「新建合集」并勾好两张", async () => {
    platform.createSkillBundle.mockResolvedValue(MANUAL);
    renderGrid();
    await screen.findByText("office-kit");
    dragOver("pdf", card("csv"));
    expect(card("csv")).toHaveAttribute("data-drop-over", "true");
    expect(screen.getByTestId("skill-drag-ghost")).toHaveTextContent("bundle.drop.create");
    await drop();
    expect(screen.queryByTestId("skill-drag-ghost")).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("checkbox", { name: "pdf" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "csv" })).toBeChecked();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "kit" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId("bundle-create-confirm"));
    });
    expect(platform.createSkillBundle).toHaveBeenCalledWith("kit", ["u-pdf", "u-csv"]);
  });

  it("多选后拖到合集上：整批直接并入；Esc 取消不并入", async () => {
    platform.addSkillBundleMembers.mockResolvedValue(MANUAL);
    renderGrid();
    await screen.findByText("my-kit");
    const target = screen.getByTestId("bundle-card-b-man");
    dragOver("pdf", target);
    fireEvent.keyDown(window, { key: "Escape" });
    await drop();
    expect(platform.addSkillBundleMembers).not.toHaveBeenCalled();

    ctrlClick("pdf");
    ctrlClick("csv");
    dragOver("pdf", target);
    expect(target).toHaveAttribute("data-drop-over", "true");
    await drop();
    expect(platform.addSkillBundleMembers).toHaveBeenCalledWith("b-man", ["u-pdf", "u-csv"]);
  });

  it("合集成员拖到空白处：移出原合集", async () => {
    platform.removeSkillBundleMembers.mockResolvedValue(INSTALLED);
    renderGrid();
    await screen.findByText("office-kit");
    expand("office-kit");
    dragOver("docx", area());
    expect(area()).toHaveAttribute("data-drop-over", "true");
    await drop();
    expect(platform.removeSkillBundleMembers).toHaveBeenCalledWith("b-dir", ["u-docx"]);
  });

  it("散装卡拖到空白处或拖回自己身上：什么都不做，也不打开详情", async () => {
    const onOpen = renderGrid();
    await screen.findByText("office-kit");
    const handle = within(card("pdf")).getByRole("button", { name: "pdf" });
    dragOver("pdf", area());
    expect(area()).not.toHaveAttribute("data-drop-over");
    await drop(handle);
    dragOver("pdf", card("pdf"));
    await drop(handle);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(platform.removeSkillBundleMembers).not.toHaveBeenCalled();
  });

  it("合集菜单改名", async () => {
    platform.renameSkillBundle.mockResolvedValue(MANUAL);
    renderGrid();
    await screen.findByText("my-kit");
    await openBundleMenuItem(1, "bundle.menu.rename");
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "renamed" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByText("bundle.rename.confirm"));
    });
    expect(platform.renameSkillBundle).toHaveBeenCalledWith("b-man", "renamed");
  });

  it("右键成员「移出合集」，确认里写清从安装生成的合集移出", async () => {
    platform.removeSkillBundleMembers.mockResolvedValue(INSTALLED);
    renderGrid();
    await screen.findByText("office-kit");
    expand("office-kit");
    fireEvent.contextMenu(card("xlsx"));
    fireEvent.click(screen.getByRole("menuitem", { name: /bundle\.menu\.removeFrom/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByTestId("bundle-leave-notice")).toHaveTextContent(
      "bundle.leave.installed",
    );
    await act(async () => {
      fireEvent.click(within(dialog).getByText(/bundle\.remove\.confirm/));
    });
    expect(platform.removeSkillBundleMembers).toHaveBeenCalledWith("b-dir", ["u-xlsx"]);
  });

  it("手动合集的卸载默认只解散、保留 Skill", async () => {
    platform.dissolveSkillBundle.mockResolvedValue(2);
    renderGrid();
    await screen.findByText("my-kit");
    await openBundleMenuItem(1, "bundle.uninstall");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("bundle.dissolve.description");
    await act(async () => {
      fireEvent.click(within(dialog).getByText("bundle.dissolve.confirm"));
    });
    expect(platform.dissolveSkillBundle).toHaveBeenCalledWith("b-man");
    expect(platform.uninstallSkillBundle).not.toHaveBeenCalled();
  });

  it("「连成员一起卸载」要二次确认并列出成员名单", async () => {
    platform.uninstallSkillBundle.mockResolvedValue(undefined);
    renderGrid();
    await screen.findByText("my-kit");
    await openBundleMenuItem(1, "bundle.uninstall");
    fireEvent.click(within(screen.getByRole("dialog")).getByText("bundle.dissolve.withMembers"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("md")).toBeInTheDocument();
    expect(within(dialog).getByText("txt")).toBeInTheDocument();
    expect(platform.uninstallSkillBundle).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByText("uninstall.confirm"));
    });
    expect(platform.uninstallSkillBundle).toHaveBeenCalledWith("b-man");
    expect(platform.dissolveSkillBundle).not.toHaveBeenCalled();
  });

  it("连成员卸载时分开列出：用户装的将卸载，其他来源只移出合集", async () => {
    const mixed = bundleOf("b-mix", "mix-kit", "manual", ["md", "market"]);
    platform.listSkillBundles.mockResolvedValue([INSTALLED, mixed]);
    renderGrid();
    await screen.findByText("mix-kit");
    await openBundleMenuItem(1, "bundle.uninstall");
    fireEvent.click(within(screen.getByRole("dialog")).getByText("bundle.dissolve.withMembers"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(
      'bundle.uninstallMixedDescription:{"name":"mix-kit","count":1,"kept":1}',
    );
    const removed = within(dialog).getByTestId("bundle-uninstall-removed");
    const kept = within(dialog).getByTestId("bundle-uninstall-kept");
    expect(removed).toHaveTextContent("md");
    expect(removed).not.toHaveTextContent("market");
    expect(kept).toHaveTextContent("market");
    expect(kept).toHaveTextContent("source.marketplace");
  });

  it("只移出一栏只显示名称和来源标签，企业来源的描述等内容一概不显示", async () => {
    // 合成的企业元数据，不是真实企业 Skill。
    const enterprise = {
      ...skill("ent-one", "enterprise_managed"),
      description: "合成描述-不应出现",
    };
    const bundle = bundleOf("b-ent", "ent-kit", "manual", ["md", "ent-one"]);
    platform.listSkillBundles.mockResolvedValue([bundle]);
    renderGrid([skill("md"), enterprise]);
    await screen.findByText("ent-kit");
    await openBundleMenuItem(0, "bundle.uninstall");
    fireEvent.click(within(screen.getByRole("dialog")).getByText("bundle.dissolve.withMembers"));
    const dialog = screen.getByRole("dialog");
    const kept = within(dialog).getByTestId("bundle-uninstall-kept");
    expect(within(kept).getByRole("listitem")).toHaveTextContent(
      /^ent-onesource\.enterprise_managed$/,
    );
    expect(dialog).not.toHaveTextContent("合成描述");
    expect(within(dialog).getByTestId("bundle-uninstall-removed")).toHaveTextContent("md");
  });
});
