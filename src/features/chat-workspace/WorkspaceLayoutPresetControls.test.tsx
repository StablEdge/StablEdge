import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const applySnapshot = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./applyWorkspaceLayoutSnapshot", () => ({
  applyWorkspaceLayoutSnapshot: applySnapshot,
}));
vi.mock("../../components/Layout/projectFiles/NamePromptModal", () => ({
  NamePromptModal: () => <div role="dialog">name-prompt</div>,
}));

import {
  PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS,
  PREF_KEY_CHAT_WORKSPACE_PROFILES,
} from "../../components/Layout/layoutPrefs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useThemeStore } from "../../stores/themeStore";
import {
  normalizeWorkspaceLayout,
  serializeWorkspaceLayout,
} from "../../stores/workspaceLayoutPrefs";
import {
  WORKSPACE_SPLIT_DIRECTION,
  makeWorkspaceLeaf,
  type WorkspaceNode,
} from "../../stores/workspaceLayoutTree";
import { WorkspaceLayoutPresetControls } from "./WorkspaceLayoutPresetControls";
import { useLayoutEditStore } from "./layoutEditStore";
import { LAYOUT_MENU_PANEL_WIDTH_PX } from "./layoutMenuStyles";

const customRoot: WorkspaceNode = {
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
  ratio: 0.35,
  children: [makeWorkspaceLeaf("conversation"), makeWorkspaceLeaf("file")],
};

describe("WorkspaceLayoutPresetControls", () => {
  beforeEach(() => {
    applySnapshot.mockClear();
    useUiPreferences.setState({
      loaded: true,
      values: {
        [PREF_KEY_CHAT_WORKSPACE_PROFILES]: JSON.stringify({
          version: 2,
          profiles: [
            {
              id: "custom-1",
              name: "My layout",
              layoutJson: serializeWorkspaceLayout(customRoot),
              tabKindPane: {},
              panes: {
                hidden: { file: false, conversation: false, editor: true, terminal: false },
              },
              updatedAt: new Date(0).toISOString(),
            },
          ],
        }),
      },
    });
  });

  it("顶栏按钮带可见文字「布局」，无障碍名称仍是完整说明", () => {
    render(<WorkspaceLayoutPresetControls />);
    const trigger = screen.getByRole("button", { name: "layoutPreset.choose" });
    expect(trigger).toHaveTextContent("layoutPreset.button");
  });

  it("点击官方预设会把官方树交给应用链路", async () => {
    const user = userEvent.setup();
    render(<WorkspaceLayoutPresetControls />);

    await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));
    await user.click(screen.getByRole("menuitem", { name: "layoutPreset.code" }));

    expect(applySnapshot).toHaveBeenCalledOnce();
    expect(applySnapshot.mock.calls[0][0]).toMatchObject({
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    });
    expect(applySnapshot.mock.calls[0][2]).toEqual({
      hidden: { file: false, conversation: false, editor: false, terminal: false },
    });
  });

  it("点击办公预设会隐藏文件区与终端", async () => {
    const user = userEvent.setup();
    render(<WorkspaceLayoutPresetControls />);

    await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));
    await user.click(screen.getByRole("menuitem", { name: "layoutPreset.office" }));

    expect(applySnapshot.mock.calls[0][2]).toEqual({
      hidden: { file: true, conversation: false, editor: false, terminal: true },
    });
  });

  it("点击自定义预设会应用保存的树与显隐快照", async () => {
    const user = userEvent.setup();
    render(<WorkspaceLayoutPresetControls />);

    await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));
    await user.click(screen.getByRole("menuitem", { name: "My layout" }));

    expect(applySnapshot).toHaveBeenCalledWith(
      normalizeWorkspaceLayout(customRoot),
      {},
      { hidden: { file: false, conversation: false, editor: true, terminal: false } },
    );
  });

  // 顶栏只留一个下拉入口，保存不再是常驻图标，否则窗口化时顶栏会被挤爆。
  it("保存当前布局常驻在下拉行内", async () => {
    const user = userEvent.setup();
    render(<WorkspaceLayoutPresetControls />);

    expect(screen.queryByRole("menuitem", { name: "layoutPreset.save" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));
    await user.click(await screen.findByRole("menuitem", { name: "layoutPreset.save" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("点击仅对话预设只保留对话区", async () => {
    const user = userEvent.setup();
    render(<WorkspaceLayoutPresetControls />);

    await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));
    await user.click(screen.getByRole("menuitem", { name: "layoutPreset.chat" }));

    expect(applySnapshot.mock.calls[0][2]).toEqual({
      hidden: { file: true, conversation: false, editor: true, terminal: true },
    });
  });

  // 最大化与窗口化共用同一个下拉：显隐开关与布局编辑一律是下拉行，不再按窗口宽度平铺。
  it("显隐开关与布局编辑始终在下拉行内", async () => {
    const user = userEvent.setup();
    useLayoutEditStore.setState({ editing: false });
    render(<WorkspaceLayoutPresetControls />);

    await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));

    // 文件 / 编辑器 / 终端 / 对话四栏 + 布局编辑 + 对话布局里的「展开所有执行过程」。
    expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(6);

    await user.click(screen.getByRole("menuitemcheckbox", { name: /layoutEdit.enter/ }));
    expect(useLayoutEditStore.getState().editing).toBe(true);
  });

  describe("对话布局分区", () => {
    beforeEach(() => {
      useThemeStore.setState({
        chatColumnWidth: "auto",
        chatFontFamily: "default",
        fontSize: "md",
      });
    });

    async function openSection() {
      const user = userEvent.setup();
      render(<WorkspaceLayoutPresetControls />);
      await user.click(screen.getByRole("button", { name: "layoutPreset.choose" }));
      return {
        user,
        section: await screen.findByRole("group", { name: "layoutPreset.chatLayoutSection" }),
      };
    }

    it("排在显示的板块之后、官方预设之前，含宽度、字体两组单选和字号拖动条", async () => {
      const { section } = await openSection();
      const menu = screen.getByRole("menu");
      const text = menu.textContent ?? "";
      expect(text.indexOf("layoutPreset.panesSection")).toBeLessThan(
        text.indexOf("layoutPreset.chatLayoutSection"),
      );
      expect(text.indexOf("layoutPreset.chatLayoutSection")).toBeLessThan(
        text.indexOf("layoutPreset.official"),
      );
      const width = within(section).getByRole("radiogroup", {
        name: "general.chatColumnWidth.title",
      });
      expect(
        within(width)
          .getAllByRole("radio")
          .map((radio) => radio.textContent),
      ).toEqual([
        "general.chatColumnWidth.auto",
        "general.chatColumnWidth.standard",
        "general.chatColumnWidth.wide",
        "general.chatColumnWidth.fill",
      ]);
      const family = within(section).getByRole("radiogroup", {
        name: "general.chatFontFamily.title",
      });
      expect(within(family).getAllByRole("radio")).toHaveLength(4);
      expect(
        within(section).getByRole("slider", { name: "general.font.sizeLabel" }),
      ).toBeInTheDocument();
      // 不再有输入框高度、单独的对话字号。
      expect(within(section).getAllByRole("radiogroup")).toHaveLength(2);
    });

    it("展开所有执行过程与设置页同一个偏好键", async () => {
      useUiPreferences.setState({ values: {} });
      const { user, section } = await openSection();
      const toggle = within(section).getByRole("menuitemcheckbox", {
        name: "general.chat.expandProcess.title",
      });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      await user.click(toggle);
      expect(useUiPreferences.getState().values[PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS]).toBe("1");
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });

    it("宽度、字体直接写进设置", async () => {
      const { user, section } = await openSection();
      await user.click(
        within(section).getByRole("radio", { name: "general.chatColumnWidth.fill" }),
      );
      expect(useThemeStore.getState().chatColumnWidth).toBe("fill");
      await user.click(
        within(section).getByRole("radio", { name: "general.chatFontFamily.serif" }),
      );
      expect(useThemeStore.getState().chatFontFamily).toBe("serif");
    });

    it("字号拖动条就是全局字号：键盘右移一档写进 fontSize", async () => {
      const { section } = await openSection();
      const slider = within(section).getByRole("slider");
      // 默认档念「第 N 档 · 默认」（t 被 mock 成原样返回 key）。
      expect(slider.getAttribute("aria-valuetext")).toBe(
        "general.font.sizeStep · general.font.sizeDefault",
      );
      expect(slider).toHaveAttribute("aria-valuemax", "9");
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      expect(useThemeStore.getState().fontSize).toBe("lg");
    });

    it("浮窗宽度是固定 px：拖动字号滑条途中和松手后都不变；拖动时有气泡，松手只提交一次", async () => {
      const { section } = await openSection();
      const menu = screen.getByRole("menu");
      const width = `${LAYOUT_MENU_PANEL_WIDTH_PX}px`;
      expect(menu.style.width).toBe(width);
      expect(menu.className).not.toMatch(/(^|\s)w-\d/);
      const slider = within(section).getByRole("slider");
      const track = slider.firstElementChild as HTMLElement;
      track.getBoundingClientRect = () => ({ left: 0, width: 900, right: 900 }) as DOMRect;
      let captured = false;
      slider.setPointerCapture = () => {
        captured = true;
      };
      slider.hasPointerCapture = () => captured;
      const commits: string[] = [];
      const unsubscribe = useThemeStore.subscribe((s) => commits.push(s.fontSize));
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 300 });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: 900 });
      expect(section.querySelector("[data-slider-bubble]")).not.toBeNull();
      expect(section.querySelector("[data-font-size-sample]")).toHaveStyle({ fontSize: "21px" });
      expect(menu.style.width).toBe(width);
      expect(useThemeStore.getState().fontSize).toBe("md");
      fireEvent.pointerUp(slider, { pointerId: 1 });
      expect(commits).toEqual(["5xl"]);
      expect(section.querySelector('[data-slider-bubble="shown"]')).toBeNull();
      expect(menu.style.width).toBe(width);
      unsubscribe();
    });
  });
});
