// @vitest-environment jsdom
/**
 * 问题导航对准当前项（3000 条，用 browserNavEmulation 模拟 Chromium 的滚动容器：scrollTop 夹在
 * [0, maxScroll]、隐藏时读得 0 而内部保留原位置、滚动位置变了才派发 scroll）：
 * - 打开（首次挂载 / 悬停进入 / 切 tab 或 0 尺寸恢复可见）：不在可视区就居中，已完整可见不动，
 *   末项到底（maxScroll）；
 * - 打开状态下当前项随对话变化：沿用贴边最小滚动；看历史时来新消息不跳，在底部时跟到底；
 * - 隐藏期间 reveal 挂起，可见后按那时最新的当前项补一次。
 */
import { act, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NAV_CLIENT_HEIGHT,
  activeRows,
  bigFixture,
  labelOf,
  measureNav,
  plainQ,
  renderNav,
  translate,
} from "../../features/chat/question-nav/__fixtures__/questionNavHarness";
import {
  captureResizeObservers,
  installNavBrowser,
} from "../../features/chat/question-nav/__fixtures__/browserNavEmulation";
import type { UserQuestionAnchor } from "./useQuestionNav";
import { NAV_REVEAL_MARGIN } from "../../features/chat/question-nav/navPlacement";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: (ids: readonly string[]) => new Map(ids.map((id) => [id, "UB 会话"])),
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

/** 用户口径：3000 条时 DOM 行数 27～37（可视区约 19 行 + 上下各 8 行 overscan）。 */
const MIN_DOM_ROWS = 27;
const MAX_DOM_ROWS = 37;
const LAST = 2999;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(questions: UserQuestionAnchor[], activeIdx: number) {
  const ro = captureResizeObservers();
  const browser = installNavBrowser();
  const view = renderNav(questions, activeIdx);
  await act(() => browser.drain());
  const settle = () => act(() => browser.drain());
  const fireResize = async () => {
    act(() => ro.fire());
    await settle();
  };
  return { ...view, browser, settle, fireResize };
}

/** 当前项那一行（唯一）及它相对可视区中线的偏移。 */
function activeRow(nav: HTMLElement, position: number) {
  const active = activeRows(nav);
  expect(active).toHaveLength(1);
  const row = measureNav(nav).rows.find((entry) => entry.el === active[0])!;
  expect(row).toBeDefined();
  return {
    label: labelOf(row.el),
    visible: row.top >= position && row.bottom <= position + NAV_CLIENT_HEIGHT,
    centerOffset: (row.top + row.bottom) / 2 - (position + NAV_CLIENT_HEIGHT / 2),
    bottom: row.bottom,
  };
}

function expectCentered(nav: HTMLElement, position: number, label: string) {
  const row = activeRow(nav, position);
  expect(row.label).toBe(label);
  expect(row.visible).toBe(true);
  expect(Math.abs(row.centerOffset)).toBeLessThanOrEqual(1);
}

function maxScroll(nav: HTMLElement): number {
  return measureNav(nav).contentHeight - NAV_CLIENT_HEIGHT;
}

function domRows(nav: HTMLElement): number {
  return nav.querySelectorAll("button").length;
}

const withNewTurns = (questions: UserQuestionAnchor[], count: number) => [
  ...questions,
  ...Array.from({ length: count }, (_, i) => plainQ(questions.length + i, "m-5")),
];

describe("ChatQuestionNav 打开时对准当前项", () => {
  it.each([
    ["中段", 1500, "问题 1500"],
    ["后段", 2400, "问题 2400"],
    ["来信组内（组自动展开）", 1515, "来信 1515"],
  ])("3000 条、当前项在%s：居中，DOM 行数 27～37", async (_name, idx, label) => {
    const { nav, browser } = await mount(bigFixture(), idx);
    expectCentered(nav, browser.position(), label);
    expect(domRows(nav)).toBeGreaterThanOrEqual(MIN_DOM_ROWS);
    expect(domRows(nav)).toBeLessThanOrEqual(MAX_DOM_ROWS);
  });

  it("当前项在前段且已完整可见：不滚动", async () => {
    const { nav, browser } = await mount(bigFixture(), 5);
    expect(browser.writes).toBe(0);
    expect(browser.position()).toBe(0);
    expect(activeRow(nav, 0)).toMatchObject({ label: "问题 5", visible: true });
  });

  it("末项：到底（scrollTop = maxScroll），底部不留空", async () => {
    const { nav, browser } = await mount(bigFixture(), LAST);
    expect(browser.position()).toBe(maxScroll(nav));
    expect(activeRow(nav, browser.position()).visible).toBe(true);
    expect(domRows(nav)).toBeLessThanOrEqual(MAX_DOM_ROWS);
  });

  it("短对话（放得下）：不滚动", async () => {
    const questions = Array.from({ length: 10 }, (_, idx) => plainQ(idx));
    const { nav, browser } = await mount(questions, 9);
    expect(browser.writes).toBe(0);
    expect(browser.position()).toBe(0);
    expect(activeRow(nav, 0).visible).toBe(true);
  });

  it("悬停离开再进入：位置不变，不写 scrollTop", async () => {
    const { nav, browser, settle } = await mount(bigFixture(), 1500);
    const position = browser.position();
    const writes = browser.writes;
    for (let i = 0; i < 3; i += 1) {
      fireEvent.mouseLeave(nav);
      fireEvent.mouseEnter(nav.parentElement!);
      await settle();
    }
    expect(browser.position()).toBe(position);
    expect(browser.writes).toBe(writes);
  });

  it("用户把导航滚走后悬停进入：重新居中到当前项", async () => {
    const { nav, browser, settle } = await mount(bigFixture(), 1500);
    nav.scrollTop = 0;
    await settle();
    fireEvent.mouseEnter(nav.parentElement!);
    await settle();
    expectCentered(nav, browser.position(), "问题 1500");
  });

  it("对话停在中段时切 tab 再切回：恢复可见即对准中段那一项", async () => {
    const { nav, browser, settle, fireResize } = await mount(bigFixture(), 1500);
    nav.scrollTop = 0;
    await settle();
    browser.hidden = true;
    await fireResize();
    browser.hidden = false;
    await fireResize();
    expectCentered(nav, browser.position(), "问题 1500");
  });
});

describe("ChatQuestionNav 打开状态下跟随当前项", () => {
  it("当前项随对话滚出可视区：贴边最小滚动（不居中）", async () => {
    const { nav, browser, update, settle } = await mount(bigFixture(), 1500);
    const questions = bigFixture();
    update(questions, 1530);
    await settle();
    const row = activeRow(nav, browser.position());
    expect(row.visible).toBe(true);
    expect(browser.position()).toBe(row.bottom - NAV_CLIENT_HEIGHT + NAV_REVEAL_MARGIN);
  });

  it("对话在底部、来了新消息且当前项跟到新末项：导航随之到底", async () => {
    const questions = bigFixture();
    const { nav, browser, update, settle } = await mount(questions, LAST);
    const more = withNewTurns(questions, 2);
    update(more, more.length - 1);
    await settle();
    expect(browser.position()).toBe(maxScroll(nav));
    expect(activeRow(nav, browser.position())).toMatchObject({ label: "问题 3001", visible: true });
  });

  it("看历史时来了新消息（当前项不变）：导航不跳", async () => {
    const questions = bigFixture();
    const { nav, browser, update, settle } = await mount(questions, 1500);
    const position = browser.position();
    const writes = browser.writes;
    update(withNewTurns(questions, 3), 1500);
    await settle();
    expect(browser.position()).toBe(position);
    expect(browser.writes).toBe(writes);
    expectCentered(nav, position, "问题 1500");
  });
});

describe("ChatQuestionNav 隐藏期间挂起 reveal", () => {
  it("隐藏期间当前项变了两次、来了新消息：可见后按最新的当前项居中（只补一次）", async () => {
    const questions = bigFixture();
    const { nav, browser, update, settle, fireResize } = await mount(questions, LAST);
    browser.hidden = true;
    await fireResize();
    const writesHidden = browser.writes;
    const more = withNewTurns(questions, 2);
    update(more, 800);
    update(more, 900);
    await settle();
    // 隐藏时读到的 scrollTop / clientHeight 都是 0：不算、不写。
    expect(browser.writes).toBe(writesHidden);
    browser.hidden = false;
    await fireResize();
    expectCentered(nav, browser.position(), "问题 900");
    const writes = browser.writes;
    await fireResize();
    expect(browser.writes).toBe(writes);
  });

  it("隐藏期间来了新消息（行布局换新）：窗口沿用隐藏前的滚动位置，不被重置到顶部", async () => {
    const questions = bigFixture();
    const { nav, browser, update, settle, fireResize } = await mount(questions, 1500);
    const position = browser.position();
    browser.hidden = true;
    await fireResize();
    update(withNewTurns(questions, 2), 1500);
    await settle();
    browser.hidden = false;
    expect(browser.position()).toBe(position);
    expectCentered(nav, position, "问题 1500");
  });
});
