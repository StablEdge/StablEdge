import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../../../i18n";
import { useThemeStore } from "../../../../stores/themeStore";
import { SETTINGS_SEARCH_SECTIONS } from "../../../conversation-search/settingsSearchIndex";
import { ChatLayoutMenuSection } from "../../../chat-workspace/ChatLayoutMenuSection";
import { GeneralAppearancePage } from "./GeneralTab";
import { GeneralChatPage } from "./GeneralChatPage";

/** 字号在「语言与外观」、宽度与字体在「对话」；同源断言要两页一起看。 */
function GeneralTab() {
  return (
    <>
      <GeneralAppearancePage />
      <GeneralChatPage />
    </>
  );
}

vi.mock("../../../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

vi.mock("../../../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  importCustomFontFile: vi.fn(),
}));

/** 设置行：标题 div → 标签列 → 行外壳；右侧下拉是行里最后一个按钮。 */
function rowTrigger(title: string): HTMLElement {
  const settings = screen.getByTestId("settings");
  const row = within(settings).getByText(title).parentElement?.parentElement;
  const trigger = row ? within(row).getAllByRole("button").at(-1) : undefined;
  if (!trigger) throw new Error(`no trigger for ${title}`);
  return trigger;
}

function renderSettings() {
  return render(
    <div data-testid="settings">
      <GeneralTab />
    </div>,
  );
}

describe("通用设置里的对话区排版", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useThemeStore.setState({ chatColumnWidth: "auto", chatFontFamily: "default", fontSize: "md" });
  });

  it("对话区宽度五个选项（自动 / 标准 / 宽 / 铺满 / 自定义），选「铺满」写进 store", async () => {
    renderSettings();
    const user = userEvent.setup();
    await user.click(rowTrigger("对话区宽度"));
    for (const name of ["自动", "标准", "宽", "铺满", "自定义"]) {
      expect(await screen.findByRole("option", { name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole("option")).toHaveLength(5);
    expect(screen.queryByRole("option", { name: "最宽" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "铺满" }));
    expect(useThemeStore.getState().chatColumnWidth).toBe("fill");
  });

  it("只保留宽度、字体两项；没有单独的对话字号和输入框默认高度", () => {
    renderSettings();
    expect(screen.getByText("对话区宽度")).toBeInTheDocument();
    expect(screen.getByText("对话字体")).toBeInTheDocument();
    expect(screen.queryByText("对话字号")).toBeNull();
    expect(screen.queryByText("输入框默认高度")).toBeNull();
  });

  it("同源：顶部栏分区里改，设置页实时跟着变；字号拖动条与「字体大小」是同一个值", async () => {
    render(
      <>
        <div data-testid="settings">
          <GeneralTab />
        </div>
        <ChatLayoutMenuSection />
      </>,
    );
    const user = userEvent.setup();
    const section = screen.getByRole("group", { name: "对话布局" });
    await user.click(
      within(within(section).getByRole("radiogroup", { name: "对话区宽度" })).getByRole("radio", {
        name: "铺满",
      }),
    );
    expect(within(rowTrigger("对话区宽度")).getByText("铺满")).toBeInTheDocument();

    act(() => useThemeStore.getState().setChatFontFamily("mono"));
    expect(
      within(within(section).getByRole("radiogroup", { name: "对话字体" })).getByRole("radio", {
        name: "等宽",
      }),
    ).toHaveAttribute("aria-checked", "true");

    act(() => useThemeStore.getState().setFontSize("xl"));
    // 两处都只写「第 N 档」，不写 px（Q299）；设置页的「字体大小」也是分段滑条。
    expect(within(section).getByRole("slider", { name: "字体大小" })).toHaveAttribute(
      "aria-valuetext",
      "第 6 档",
    );
    const settingsSlider = within(screen.getByTestId("settings")).getByRole("slider", {
      name: "字体大小",
    });
    expect(settingsSlider).toHaveAttribute("aria-valuetext", "第 6 档");
    expect(screen.getByTestId("settings").textContent).not.toMatch(/\d+px/);
  });

  it("字号滑条（设置页、顶部栏两处）：拖动中全局字号不变，松手才改一次", () => {
    render(
      <>
        <div data-testid="settings">
          <GeneralTab />
        </div>
        <ChatLayoutMenuSection />
      </>,
    );
    const section = screen.getByRole("group", { name: "对话布局" });
    const sliders = [
      within(screen.getByTestId("settings")).getByRole("slider", { name: "字体大小" }),
      within(section).getByRole("slider", { name: "字体大小" }),
    ];
    const seen: string[] = [];
    const unsubscribe = useThemeStore.subscribe((s) => seen.push(s.fontSize));
    for (const [n, slider] of sliders.entries()) {
      act(() => useThemeStore.setState({ fontSize: "md" }));
      seen.length = 0;
      const track = slider.firstElementChild as HTMLElement;
      track.getBoundingClientRect = () => ({ left: 0, width: 900, right: 900 }) as DOMRect;
      let captured = false;
      slider.setPointerCapture = () => {
        captured = true;
      };
      slider.hasPointerCapture = () => captured;
      // 900px 轨道 9 段，每段 100px：从第 4 档拖到第 8 档。
      fireEvent.pointerDown(slider, { button: 0, pointerId: n + 1, clientX: 300 });
      for (const clientX of [400, 500, 600, 700]) {
        fireEvent.pointerMove(slider, { pointerId: n + 1, clientX });
      }
      expect(useThemeStore.getState().fontSize).toBe("md");
      expect(slider).toHaveAttribute("aria-valuetext", "第 8 档");
      fireEvent.pointerUp(slider, { pointerId: n + 1 });
      expect(useThemeStore.getState().fontSize).toBe("3xl");
      expect(seen).toEqual(["3xl"]);
    }
    unsubscribe();
  });

  it("ar-EG（RTL）：设置页和顶部栏两处字号滑条都镜像，ArrowLeft 加大、点靠左处是大档", async () => {
    await initI18n("ar-EG");
    try {
      expect(document.documentElement.dir).toBe("rtl");
      const { container } = render(
        <>
          <div data-testid="settings">
            <GeneralTab />
          </div>
          <ChatLayoutMenuSection />
        </>,
      );
      const sliders = [...container.querySelectorAll<HTMLElement>('[role="slider"]')];
      expect(sliders).toHaveLength(2);
      for (const [n, slider] of sliders.entries()) {
        act(() => useThemeStore.setState({ fontSize: "md" }));
        expect(getComputedStyle(slider).direction).toBe("rtl");
        fireEvent.keyDown(slider, { key: "ArrowLeft" });
        expect(useThemeStore.getState().fontSize).toBe("lg");
        fireEvent.keyDown(slider, { key: "ArrowRight" });
        expect(useThemeStore.getState().fontSize).toBe("md");
        const thumb = slider.querySelector<HTMLElement>("[data-slider-thumb]");
        expect(thumb?.style.insetInlineStart).toBe(`${(3 / 9) * 100}%`);
        const track = slider.firstElementChild as HTMLElement;
        track.getBoundingClientRect = () => ({ left: 0, width: 900, right: 900 }) as DOMRect;
        let captured = false;
        slider.setPointerCapture = () => {
          captured = true;
        };
        slider.hasPointerCapture = () => captured;
        // RTL 从右缘量：clientX=0 是最左 = 最大档。
        fireEvent.pointerDown(slider, { button: 0, pointerId: n + 1, clientX: 0 });
        fireEvent.pointerUp(slider, { pointerId: n + 1 });
        expect(useThemeStore.getState().fontSize).toBe("5xl");
      }
    } finally {
      await initI18n("zh-CN");
    }
  });

  it("设置搜索能搜到宽度、字体两项（「通用 › 对话」页）", () => {
    for (const key of ["general.chatColumnWidth.title", "general.chatFontFamily.title"]) {
      expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).toContain(key);
    }
    expect(SETTINGS_SEARCH_SECTIONS["general.chat"]).not.toContain("general.chatFontSize.title");
  });
});
