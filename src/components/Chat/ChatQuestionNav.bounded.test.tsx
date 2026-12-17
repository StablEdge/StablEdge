// @vitest-environment jsdom
/**
 * 卡死排查的有界性压力测试：按用户的操作顺序（3000 条长对话 → 悬停 → 切 tab 隐藏、期间来新消息
 * → 切回 → 悬停、tip 打开 → 截图：失焦 / resize / ResizeObserver / 离开再进入 ×20）跑真组件，
 * 导航的渲染次数、scroll 事件与 scrollTop 写入次数都有固定上界（与重复次数无关），最终对准末项。
 *
 * 修前（06140dd23）同一序列：渲染 56 次、scroll 事件 23 个且随重复次数线性增长，当前项一直不可见。
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  NAV_CLIENT_HEIGHT,
  activeRows,
  bigFixture,
  measureNav,
  plainQ,
  renderNav,
  translate,
} from "../../features/chat/question-nav/__fixtures__/questionNavHarness";
import {
  captureResizeObservers,
  installNavBrowser,
} from "../../features/chat/question-nav/__fixtures__/browserNavEmulation";

const h = vi.hoisted(() => ({ translations: 0 }));
// 导航本身与来源行 / 组行每次渲染都调 useTranslation：拿它数重渲。
vi.mock("react-i18next", () => ({
  useTranslation: () => {
    h.translations += 1;
    return { t: translate };
  },
}));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: (ids: readonly string[]) => new Map(ids.map((id) => [id, "UB 会话"])),
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

/** 截图那一段的重复次数：上界与它无关。 */
const REPEATS = 20;
/** 挂载之后整段序列的上界（修后实测：渲染 2、scroll 事件 1、写入 1）。 */
const MAX_RENDERS_AFTER_MOUNT = 6;
const MAX_SCROLL_EVENTS = 4;
const MAX_WRITES = 4;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // jsdom 本身没有 checkVisibility：用例里装上的删掉即还原。
  delete (HTMLElement.prototype as { checkVisibility?: unknown }).checkVisibility;
});

it.each([
  ["scroll 事件异步派发", false, false],
  ["scroll 事件在 setter 里同步派发", true, false],
  ["环境支持 checkVisibility（隐藏时为 false）", false, true],
])("用户操作序列（%s）：计数有上界，最终对准末项", async (_name, syncScroll, visibilityApi) => {
  const errors = vi.spyOn(console, "error");
  const ro = captureResizeObservers();
  const browser = installNavBrowser({ syncScroll });
  if (visibilityApi) {
    HTMLElement.prototype.checkVisibility = function checkVisibility() {
      return !browser.hidden;
    };
  }
  const settle = () => act(() => browser.drain());
  const questions = bigFixture();
  const { nav, update } = renderNav(questions, 2999);
  await settle();
  const container = nav.parentElement!;
  const mounted = {
    renders: h.translations,
    scrolls: browser.scrollEvents,
    writes: browser.writes,
  };

  fireEvent.mouseEnter(container);
  await settle();
  // 切 tab：维护者 → 桌面（隐藏），隐藏期间来了新消息、当前项跟到新末项。
  browser.hidden = true;
  act(() => ro.fire());
  const more = [...questions, plainQ(3000, "m-5"), plainQ(3001, "m-5")];
  update(more, 3001);
  await settle();
  // 桌面 → 维护者，再悬停、打开 tip。
  browser.hidden = false;
  act(() => ro.fire());
  await settle();
  fireEvent.mouseEnter(container);
  await settle();
  const items = screen.getAllByTestId("question-nav-item");
  fireEvent.mouseEnter(items[items.length - 1]);
  const beforeRepeats = { renders: h.translations, scrolls: browser.scrollEvents };
  // Win+Shift+S：失焦、尺寸 / DPI 变化、悬停离开再进入。
  for (let i = 0; i < REPEATS; i += 1) {
    act(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("resize"));
      ro.fire();
    });
    fireEvent.mouseLeave(nav);
    fireEvent.mouseEnter(container);
    await settle();
  }

  // 重复段不渲染导航、不滚动：上界与重复次数无关。
  expect(h.translations).toBe(beforeRepeats.renders);
  expect(browser.scrollEvents).toBe(beforeRepeats.scrolls);
  expect(h.translations - mounted.renders).toBeLessThanOrEqual(MAX_RENDERS_AFTER_MOUNT);
  expect(browser.scrollEvents - mounted.scrolls).toBeLessThanOrEqual(MAX_SCROLL_EVENTS);
  expect(browser.writes - mounted.writes).toBeLessThanOrEqual(MAX_WRITES);
  const loops = errors.mock.calls.filter(([message]) =>
    String(message).includes("Maximum update depth"),
  );
  expect(loops).toHaveLength(0);

  // 最终：末项（新来的第 3001 条）可见，导航在最底部。
  const { rows, contentHeight } = measureNav(nav);
  const active = rows.find((row) => row.el === activeRows(nav)[0])!;
  const position = browser.position();
  expect(position).toBe(contentHeight - NAV_CLIENT_HEIGHT);
  expect(active.top).toBeGreaterThanOrEqual(position);
  expect(active.bottom).toBeLessThanOrEqual(position + NAV_CLIENT_HEIGHT);
});
