import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TYPE_SCALE_BY_BASE_PX, TYPE_SCALE_LEADING_PX } from "../../stores/typeScale";
import { AccountMenu } from "./AccountMenu";
import {
  ACCOUNT_MENU_MODEL_LIST_FADE,
  ACCOUNT_MENU_MODEL_LIST_FULL_ROWS,
  ACCOUNT_MENU_MODEL_LIST_MAX_HEIGHT,
  ACCOUNT_MENU_MODEL_NAME_LINE,
  ACCOUNT_MENU_MODEL_PEEK_TOKEN_RATIO,
  ACCOUNT_MENU_MODEL_ROW_GAP,
  ACCOUNT_MENU_MODEL_TOKEN_LINE,
  ACCOUNT_MENU_VIEWPORT_MARGIN_PX,
  SCROLL_AREA_MAX_HEIGHT_VAR,
  SCROLL_FADE_BOTTOM_VAR,
  SCROLL_FADE_TOP_VAR,
} from "./constants";

/** 用户报告的场景：18 个模型、窗口只有约 600px 高；这里再压矮一些。 */
const MODEL_COUNT = 18;
const SMALL_WINDOW_HEIGHT = 420;
/** Tab 最多按这么多次还没走到「退出登录」就算失败（防死循环）。 */
const MAX_TAB_PRESSES = 40;
/** 装得下、不用滚动的模型数。 */
const FEW_MODEL_COUNT = 3;
/** 维护者定的渐隐上限：不超过半行高度的 60%。 */
const MAX_FADE_OF_HALF_ROW = 0.6;
/** jsdom 没有布局，用 1280×600 实测的列表尺寸模拟溢出。 */
const LIST_CLIENT_HEIGHT = 264;
const LIST_SCROLL_HEIGHT = 708;
const NO_FADE = "0px";
/** 行内间距类（padding / margin / space）：出现就会把行撑得比两行文字高。 */
const SPACING_CLASS = /^(p|m)[trblxy]?-|^space-/;

const logout = vi.fn();

vi.mock("../../api/billing/personalPayment", () => ({
  fetchPersonalWallet: vi.fn(),
  fetchRechargeBills: vi.fn(async () => []),
}));

const entitlementState = vi.hoisted(() => ({
  quota: null as unknown,
  extensionOptions: [] as unknown[],
  loadStatus: "idle" as const,
  ownershipDepartment: { departmentName: "技术部" },
  refresh: vi.fn(),
}));

vi.mock("../../stores/authStore", () => ({
  useAuthStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      username: "tester",
      profile: { realName: "", nickname: "Tester", avatarUrl: "" },
      activeCompany: { companyName: "杭州外脑知能科技有限公司" },
      principalKind: "enterprise",
      logout,
    }),
}));

vi.mock("../../stores/enterpriseEntitlementStore", () => ({
  useEnterpriseEntitlementStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector(entitlementState),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        "profile.quotaTitle": "可用额度",
        "profile.quotaUnlimited": "不限额",
        "profile.quotaUnitYuan": "元/月",
        "profile.quotaMonthly": "当月用量",
        "profile.quotaPercent": "{{percent}}%",
        "profile.quotaTokens": "{{count}} token",
        "profile.affiliationTitle": "用户归属",
        "profile.department": "部门",
        "profile.settings": "设置",
        "profile.logout": "退出登录",
      };
      return map[key] ?? key;
    },
  }),
}));

function manyModels(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    modelKey: `model-${index}`,
    modelName: `model-${index}`,
    amount: `${count - index}.00000000`,
    totalTokens: (count - index) * 1000,
  }));
}

let originalInnerHeight = window.innerHeight;

beforeEach(() => {
  originalInnerHeight = window.innerHeight;
  Object.defineProperty(window, "innerHeight", { configurable: true, value: SMALL_WINDOW_HEIGHT });
  window.dispatchEvent(new Event("resize"));
  entitlementState.quota = {
    yyyymm: 202611,
    budget: "0",
    used: "171.00000000",
    remaining: "0",
    unlimited: true,
    source: "department",
    byModel: manyModels(MODEL_COUNT),
  };
});

afterEach(() => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
  logout.mockClear();
  entitlementState.quota = null;
});

function openMenu() {
  render(<AccountMenu sidebarOpen onOpenSettings={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("Tester"));
  return screen.getByRole("menu");
}

describe("AccountMenu 小窗口 + 多模型布局", () => {
  it("面板限高并竖排三段：额度总览固定、明细可滚动、设置与退出固定在底部", () => {
    const menu = openMenu();
    const classes = menu.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["flex", "flex-col", "overflow-hidden"]));
    expect(classes).not.toContain("overflow-visible");
    expect(menu.style.maxHeight).toContain(`${ACCOUNT_MENU_VIEWPORT_MARGIN_PX * 2}px`);

    const header = screen.getByTestId("account-menu-header");
    const scroll = screen.getByTestId("account-menu-scroll");
    const actions = screen.getByTestId("account-menu-actions");
    expect(header.className.split(/\s+/)).toContain("shrink-0");
    expect(within(header).getByText("可用额度")).toBeTruthy();
    expect(scroll.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["min-h-0", "flex-1", "overflow-y-auto", "overscroll-contain"]),
    );
    expect(within(scroll).getByText("用户归属")).toBeTruthy();
    expect(scroll.contains(header)).toBe(false);

    // 底部操作区不在滚动区里、排在面板最后，任何高度下都渲染。
    expect(scroll.contains(actions)).toBe(false);
    expect(actions.className.split(/\s+/)).toContain("shrink-0");
    expect(menu.lastElementChild).toBe(actions);
    expect(within(actions).getByRole("button", { name: "设置" })).toBeTruthy();
    expect(within(actions).getByRole("button", { name: "退出登录" })).toBeTruthy();
  });

  it("分模型列表自身限高、在区域内滚动，滚轮不穿透", () => {
    openMenu();
    const list = screen.getByTestId("quota-model-list");
    expect(list.querySelectorAll("li")).toHaveLength(MODEL_COUNT);
    expect(list.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "sd-hover-scroll",
        "overflow-y-auto",
        "overscroll-contain",
        "max-h-[var(--account-scroll-max-height)]",
      ]),
    );
    expect(list.style.getPropertyValue(SCROLL_AREA_MAX_HEIGHT_VAR)).toBe(
      ACCOUNT_MENU_MODEL_LIST_MAX_HEIGHT,
    );
    expect(screen.getByTestId("account-menu-scroll").contains(list)).toBe(true);
  });

  it("列表可视高度 = 6 整行 + 第 7 行模型名 + 半截 token；滚到底后底部不再渐隐", () => {
    expect(ACCOUNT_MENU_MODEL_LIST_FULL_ROWS).toBe(6);
    const pitch = `(${ACCOUNT_MENU_MODEL_NAME_LINE} + ${ACCOUNT_MENU_MODEL_TOKEN_LINE} + ${ACCOUNT_MENU_MODEL_ROW_GAP})`;
    const peekToken = `${ACCOUNT_MENU_MODEL_TOKEN_LINE} * ${ACCOUNT_MENU_MODEL_PEEK_TOKEN_RATIO}`;
    expect(ACCOUNT_MENU_MODEL_LIST_MAX_HEIGHT).toBe(
      `calc(${ACCOUNT_MENU_MODEL_LIST_FULL_ROWS} * ${pitch} + ${ACCOUNT_MENU_MODEL_NAME_LINE} + ${peekToken})`,
    );
    // 渐隐正好等于露出的半截 token，所以碰不到上面的模型名。
    expect(ACCOUNT_MENU_MODEL_LIST_FADE).toBe(`calc(${peekToken})`);

    openMenu();
    const list = screen.getByTestId("quota-model-list");
    Object.defineProperty(list, "clientHeight", { configurable: true, value: LIST_CLIENT_HEIGHT });
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: LIST_SCROLL_HEIGHT });
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(list.style.getPropertyValue(SCROLL_FADE_BOTTOM_VAR)).toBe(ACCOUNT_MENU_MODEL_LIST_FADE);
    expect(list.style.getPropertyValue(SCROLL_FADE_TOP_VAR)).toBe(NO_FADE);

    list.scrollTop = LIST_SCROLL_HEIGHT - LIST_CLIENT_HEIGHT;
    fireEvent.scroll(list);
    expect(list.style.getPropertyValue(SCROLL_FADE_BOTTOM_VAR)).toBe(NO_FADE);
    expect(list.dataset.fadeBottom).toBe("false");
    expect(list.style.getPropertyValue(SCROLL_FADE_TOP_VAR)).toBe(ACCOUNT_MENU_MODEL_LIST_FADE);
  });

  it("各字号档下渐隐都不超过半行的 60%，且只落在 token 那一行", () => {
    for (const scale of Object.values(TYPE_SCALE_BY_BASE_PX)) {
      const nameLine = scale.caption + TYPE_SCALE_LEADING_PX.caption;
      const tokenLine = scale.micro + TYPE_SCALE_LEADING_PX.micro;
      const fade = tokenLine * ACCOUNT_MENU_MODEL_PEEK_TOKEN_RATIO;
      expect(fade).toBeLessThanOrEqual(((nameLine + tokenLine) / 2) * MAX_FADE_OF_HALF_ROW);
      expect(fade).toBeLessThan(tokenLine);
    }
  });

  it("每行只有模型名（caption）和 token（micro）两行，行高就是两档行高之和", () => {
    openMenu();
    const rows = screen.getByTestId("quota-model-list").querySelectorAll("li");
    for (const row of rows) {
      const [nameLine, tokenLine] = Array.from(row.children);
      expect(row.children).toHaveLength(2);
      const nameClasses = nameLine.className.split(/\s+/);
      // 根因：items-baseline 让圆点按边框合成基线，实测把模型名行从 18px 撑到 20.19px。
      expect(nameClasses).toEqual(expect.arrayContaining(["text-caption", "items-center"]));
      expect(nameClasses).not.toContain("items-baseline");
      expect(tokenLine.className.split(/\s+/)).toContain("text-micro");
      for (const el of [row, nameLine, tokenLine]) {
        expect(el.className.split(/\s+/).filter((c) => SPACING_CLASS.test(c))).toEqual([]);
      }
    }
  });

  it("模型不多时不渐隐、不留空白：只限最大高度，高度随内容", () => {
    entitlementState.quota = {
      ...(entitlementState.quota as Record<string, unknown>),
      byModel: manyModels(FEW_MODEL_COUNT),
    };
    openMenu();
    const list = screen.getByTestId("quota-model-list");
    expect(list.querySelectorAll("li")).toHaveLength(FEW_MODEL_COUNT);
    expect(list.style.getPropertyValue(SCROLL_FADE_BOTTOM_VAR)).toBe(NO_FADE);
    expect(list.style.getPropertyValue(SCROLL_FADE_TOP_VAR)).toBe(NO_FADE);
    expect(list.dataset.fadeBottom).toBe("false");
    expect(list.style.height).toBe("");
    expect(list.className.split(/\s+/).filter((c) => /^h-/.test(c))).toEqual([]);
  });

  it("Tab 能走到「退出登录」且菜单保持打开，回车即可退出", async () => {
    const user = userEvent.setup();
    render(<AccountMenu sidebarOpen onOpenSettings={vi.fn()} />);
    await user.click(screen.getByLabelText("Tester"));
    const logoutButton = screen.getByRole("button", { name: "退出登录" });

    for (let i = 0; i < MAX_TAB_PRESSES && document.activeElement !== logoutButton; i += 1) {
      await user.tab();
    }
    expect(document.activeElement).toBe(logoutButton);
    expect(screen.getByRole("menu")).toBeTruthy();

    await user.keyboard("{Enter}");
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("Esc 关闭菜单", async () => {
    openMenu();
    const trigger = screen.getByLabelText("Tester");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // 收起时先播完退场动画再卸载（OverlayShell），所以要等。
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});
