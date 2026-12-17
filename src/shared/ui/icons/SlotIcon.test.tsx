import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ICON_SIZE_TIER, THEMED_ICON_CLASS, THEMED_ICON_VAR } from "./constants";
import { clearThemeIcons, setThemeIcons, type ThemeIconTableInput } from "./iconRegistry";
import { ICON_SLOT, ICON_SLOT_DEFAULTS, THEMEABLE_ICON_SLOTS } from "./iconSlots";
import { THEMEABLE_ICON_NAMES } from "./registered";
import { SlotIcon } from "./SlotIcon";

const EXPECTED_SLOT_COUNT = 68;
const BY_NAME_URL = "blob:theme/settings-by-name";
const BY_SLOT_URL = "blob:theme/settings-by-slot";

function applyTheme(table: Partial<ThemeIconTableInput>): void {
  act(() => {
    setThemeIcons({ byName: table.byName ?? {}, bySlot: table.bySlot ?? {} });
  });
}

function maskUrlOf(container: HTMLElement): string {
  const host = container.firstElementChild;
  if (!(host instanceof HTMLElement)) throw new Error("expected an HTML host element");
  return host.style.getPropertyValue(THEMED_ICON_VAR.URL);
}

afterEach(() => {
  act(() => {
    clearThemeIcons();
  });
});

describe("SlotIcon：默认图标", () => {
  it("主题没换时渲染登记的默认 lucide 图标，没传 size 用尺寸档", () => {
    const { container } = render(<SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveClass("lucide-settings");
    const tier = ICON_SLOT_DEFAULTS[ICON_SLOT.NAV_SETTINGS].size;
    expect(svg).toHaveAttribute("width", String(ICON_SIZE_TIER[tier]));
  });

  it("挂载点显式传的 size 与其余 props 优先", () => {
    const { container } = render(
      <SlotIcon slot={ICON_SLOT.NAV_SETTINGS} size={12} className="shrink-0" aria-hidden />,
    );
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("width", "12");
    expect(svg).toHaveClass("shrink-0");
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });

  it("每个图标位都能渲染出默认图标", () => {
    for (const slot of THEMEABLE_ICON_SLOTS) {
      const { container, unmount } = render(<SlotIcon slot={slot} />);
      expect(container.querySelector("svg"), slot).not.toBeNull();
      unmount();
    }
  });
});

describe("SlotIcon：主题替换", () => {
  it("只换了默认图标的名字时跟着换", () => {
    applyTheme({ byName: { Settings: { kind: "mask", url: BY_NAME_URL } } });
    const { container } = render(<SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />);
    expect(maskUrlOf(container)).toBe(`url("${BY_NAME_URL}")`);
  });

  it("图标位优先于图标名", () => {
    applyTheme({
      byName: { Settings: { kind: "mask", url: BY_NAME_URL } },
      bySlot: { [ICON_SLOT.NAV_SETTINGS]: { kind: "mask", url: BY_SLOT_URL } },
    });
    const { container } = render(<SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />);
    expect(maskUrlOf(container)).toBe(`url("${BY_SLOT_URL}")`);
  });

  it("换了别的图标位不影响本位（两个位默认图标同为 X）", () => {
    applyTheme({ bySlot: { [ICON_SLOT.MODAL_CLOSE]: { kind: "mask", url: BY_SLOT_URL } } });
    const { container } = render(<SlotIcon slot={ICON_SLOT.TAB_CLOSE} />);
    expect(container.querySelector("svg")).toHaveClass("lucide-x");
  });

  it("允许彩色图的位渲染 <img>，不允许的位把彩色源按遮罩画", () => {
    expect(ICON_SLOT_DEFAULTS[ICON_SLOT.NAV_SETTINGS].colored).toBe(true);
    expect(ICON_SLOT_DEFAULTS[ICON_SLOT.MODAL_CLOSE].colored).toBe(false);
    applyTheme({
      bySlot: {
        [ICON_SLOT.NAV_SETTINGS]: { kind: "image", url: BY_SLOT_URL },
        [ICON_SLOT.MODAL_CLOSE]: { kind: "image", url: BY_SLOT_URL },
      },
    });
    const colored = render(<SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />);
    expect(colored.container.querySelector("img")).toHaveAttribute("src", BY_SLOT_URL);
    const mono = render(<SlotIcon slot={ICON_SLOT.MODAL_CLOSE} />);
    expect(mono.container.querySelector("img")).toBeNull();
    expect(mono.container.firstElementChild).toHaveClass(THEMED_ICON_CLASS.MASK);
  });

  it("已挂载的图标位在换主题 / 清空后跟着重画", () => {
    const { container } = render(<SlotIcon slot={ICON_SLOT.PANE_HIDE} />);
    expect(container.querySelector("svg")).not.toBeNull();
    applyTheme({ bySlot: { [ICON_SLOT.PANE_HIDE]: { kind: "mask", url: BY_SLOT_URL } } });
    expect(container.querySelector("svg")).toBeNull();
    act(() => {
      clearThemeIcons();
    });
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("图标位登记表", () => {
  it("68 个位，id 不重复，与 ICON_SLOT 的值同序", () => {
    expect(THEMEABLE_ICON_SLOTS).toHaveLength(EXPECTED_SLOT_COUNT);
    expect(new Set(THEMEABLE_ICON_SLOTS).size).toBe(EXPECTED_SLOT_COUNT);
    expect(THEMEABLE_ICON_SLOTS).toEqual(Object.values(ICON_SLOT));
  });

  it("每个位的默认图标都已登记，尺寸档合法", () => {
    for (const slot of THEMEABLE_ICON_SLOTS) {
      const spec = ICON_SLOT_DEFAULTS[slot];
      expect(THEMEABLE_ICON_NAMES, slot).toContain(spec.icon);
      expect(Object.keys(ICON_SIZE_TIER), slot).toContain(spec.size);
    }
  });

  it("THEMEABLE_ICON_NAMES 按码点排序且不重复", () => {
    const sorted = [...THEMEABLE_ICON_NAMES].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(THEMEABLE_ICON_NAMES).toEqual(sorted);
    expect(new Set(THEMEABLE_ICON_NAMES).size).toBe(THEMEABLE_ICON_NAMES.length);
  });
});
