import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: () => undefined,
}));
// 与 diffLayout.test 同法：只看 store 里的值（未登录时不会真的调宿主命令）。
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_COMPOSER_PINNED_SKILLS } from "./skillPins";
import {
  SKILL_MENU_DESC_CLASS,
  SKILL_MENU_IDX_ATTR,
  SKILL_MENU_LIST_CLASS,
  SKILL_MENU_LIST_MAX_HEIGHT_PX,
  SKILL_MENU_MAX_VISIBLE_ROWS,
  SKILL_MENU_PIN_ON_CLASS,
  SKILL_MENU_ROW_ACTIVE_CLASS,
  SKILL_MENU_ROW_GAP_PX,
  SKILL_MENU_ROW_HEIGHT_PX,
  SkillSuggestMenu,
  type SkillSuggestMenuProps,
} from "./SkillSuggestMenu";
import type { SkillBrief } from "./chatHelpers";

const SKILL_COUNT = 12;
const skills: SkillBrief[] = Array.from({ length: SKILL_COUNT }, (_, i) => ({
  name: `skill-${i}`,
  description: i === 0 ? "" : `一段很长很长的描述 ${i}`.repeat(10),
  enabled: true,
}));

function renderMenu(overrides: Partial<SkillSuggestMenuProps> = {}) {
  const props: SkillSuggestMenuProps = {
    open: true,
    skills,
    activeIdx: 0,
    panelRef: { current: null },
    onActiveIdxChange: vi.fn(),
    onPick: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const view = render(
    <div className="relative">
      <SkillSuggestMenu {...props} />
    </div>,
  );
  return { ...view, props };
}

describe("SkillSuggestMenu", () => {
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  it("分组标题显示过滤后的条数", () => {
    renderMenu({ skills: skills.slice(0, 3) });
    expect(screen.getByText("composer.skillMenu.group:3")).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("每行：技能名 + 同一行单行截断的描述；空描述走兜底文案", () => {
    renderMenu();
    const rows = screen.getAllByRole("option");
    expect(rows[0].style.height).toBe(`${SKILL_MENU_ROW_HEIGHT_PX}px`);
    const desc = rows[1].querySelector(`.${SKILL_MENU_DESC_CLASS.split(" ").join(".")}`);
    expect(desc).not.toBeNull();
    expect(desc?.className).toContain("truncate");
    expect(desc?.className).toContain("min-w-0");
    expect(rows[0]).toHaveTextContent("composer.noDescription");
  });

  it("列表区最大高度为固定行数（含行间距），超出在内部滚动", () => {
    renderMenu();
    const list = screen.getAllByRole("option")[0].parentElement as HTMLElement;
    const gaps = SKILL_MENU_ROW_GAP_PX * (SKILL_MENU_MAX_VISIBLE_ROWS - 1);
    expect(SKILL_MENU_LIST_MAX_HEIGHT_PX).toBe(
      SKILL_MENU_ROW_HEIGHT_PX * SKILL_MENU_MAX_VISIBLE_ROWS + gaps,
    );
    expect(list.style.maxHeight).toBe(`${SKILL_MENU_LIST_MAX_HEIGHT_PX}px`);
    expect(list.className).toContain("overflow-y-auto");
  });

  it("间距：列表预留滚动条并留右内边距，行与行之间有垂直间距", () => {
    renderMenu();
    const list = screen.getAllByRole("option")[0].parentElement as HTMLElement;
    expect(list.className).toBe(SKILL_MENU_LIST_CLASS);
    expect(list.className).toContain("[scrollbar-gutter:stable]");
    expect(list.className).toMatch(/(^|\s)pr-/);
    expect(list.style.rowGap).toBe(`${SKILL_MENU_ROW_GAP_PX}px`);
  });

  it("选中行高亮，并滚入列表视野", () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const { rerender, props } = renderMenu({ activeIdx: 0 });
    const target = SKILL_COUNT - 1;
    rerender(
      <div className="relative">
        <SkillSuggestMenu {...props} activeIdx={target} />
      </div>,
    );
    const active = screen.getAllByRole("option")[target];
    expect(active.getAttribute(SKILL_MENU_IDX_ATTR)).toBe(String(target));
    expect(active.className).toContain(SKILL_MENU_ROW_ACTIVE_CLASS);
    expect(active).toHaveAttribute("aria-selected", "true");
    expect(scrolled.at(-1)).toBe(active);
  });

  it("悬停切换选中、点击插入", () => {
    const { props } = renderMenu();
    const row = screen.getAllByRole("option")[2];
    fireEvent.mouseEnter(row);
    expect(props.onActiveIdxChange).toHaveBeenCalledWith(2);
    fireEvent.click(row);
    expect(props.onPick).toHaveBeenCalledWith("skill-2");
  });

  it("点击图钉切换置顶并写进偏好，不触发插入，按下不抢焦点", () => {
    const { props } = renderMenu();
    const pin = screen.getAllByRole("button", { name: "composer.skillMenu.pin" })[3];
    const down = fireEvent.mouseDown(pin);
    expect(down).toBe(false); // preventDefault 生效
    fireEvent.click(pin);
    expect(props.onPick).not.toHaveBeenCalled();
    const raw = useUiPreferences.getState().values[PREF_KEY_COMPOSER_PINNED_SKILLS];
    expect(JSON.parse(raw)).toEqual(["skill-3"]);
    const pinned = screen.getByRole("button", { name: "composer.skillMenu.unpin" });
    expect(pinned).toHaveAttribute("aria-pressed", "true");
    expect(pinned.className).toContain(SKILL_MENU_PIN_ON_CLASS);

    fireEvent.click(pinned);
    const after = useUiPreferences.getState().values[PREF_KEY_COMPOSER_PINNED_SKILLS];
    expect(JSON.parse(after)).toEqual([]);
    expect(props.onPick).not.toHaveBeenCalled();
  });
});
