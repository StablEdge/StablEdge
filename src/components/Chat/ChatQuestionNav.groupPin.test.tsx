// @vitest-environment jsdom
/**
 * 点组行展开 / 收起时钉住被点的组行（11-21 dev 验收不过的缺陷 2）：导航滚到远处点组时，
 * 不再按 follow 把导航拽回远处的当前项；组行留在光标下，导航滚动位置不变；不触发对话跳转
 * （不碰对话的渲染窗口）。当前项就在组旁或组内时照常唯一高亮。
 */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeRows,
  bigFixture,
  labelOf,
  measureNav,
  mockNavClientHeight,
  peerQ,
  plainQ,
  renderNav,
  translate,
} from "../../features/chat/question-nav/__fixtures__/questionNavHarness";
import {
  NAV_GROUP_TEST_ID,
  NAV_GROUP_TONE,
} from "../../features/chat/question-nav/navVirtualConstants";
import {
  buildNavRowLayout,
  groupRowTop,
  pinnedScrollTop,
} from "../../features/chat/question-nav/navRowLayout";
import { NAV_PADDING_BLOCK } from "../../features/chat/question-nav/navPlacement";
import { NAV_ROW_KIND, type NavRow } from "../../features/chat/question-nav/navRows";
import type { UserQuestionAnchor } from "./useQuestionNav";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: (ids: readonly string[]) => new Map(ids.map((id) => [id, "UB 会话"])),
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

const LAST = 2999;
/** 被点的组行距导航可视区顶的距离。 */
const GROUP_VIEW_TOP = 100;
const FAR_SCROLL_TOP = 2000;

/** 0 普通、1..3 来信（组 ×3）、4 普通。 */
const SMALL: UserQuestionAnchor[] = [plainQ(0), peerQ(1), peerQ(2), peerQ(3), plainQ(4)];

function groupOffset(nav: HTMLElement, group: HTMLElement): number {
  const row = measureNav(nav).rows.find((entry) => entry.el === group);
  expect(row).toBeDefined();
  return row!.top - nav.scrollTop;
}

beforeEach(() => {
  mockNavClientHeight();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatQuestionNav 组行展开 / 收起钉位", () => {
  it("导航滚到远处点组行：滚动位置不变、组行仍在原位，不把导航拽回当前项，也不触发对话跳转", () => {
    const { nav, scrollToQuestion } = renderNav(bigFixture(), LAST);
    nav.scrollTop = FAR_SCROLL_TOP;
    fireEvent.scroll(nav);
    const target = measureNav(nav).rows.find((row) => row.el.dataset.testid === NAV_GROUP_TEST_ID);
    expect(target).toBeDefined();
    const group = target!.el;
    nav.scrollTop = target!.top - GROUP_VIEW_TOP;
    fireEvent.scroll(nav);
    const before = nav.scrollTop;
    expect(groupOffset(nav, group)).toBe(GROUP_VIEW_TOP);
    // 当前项（最后一条）在远处、不在虚拟窗口里：这就是监控里的 active=-1。
    expect(activeRows(nav)).toHaveLength(0);

    fireEvent.click(group);
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(nav.scrollTop).toBe(before);
    expect(groupOffset(nav, group)).toBe(GROUP_VIEW_TOP);

    fireEvent.click(group);
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(nav.scrollTop).toBe(before);
    expect(groupOffset(nav, group)).toBe(GROUP_VIEW_TOP);
    expect(scrollToQuestion).not.toHaveBeenCalled();
  });

  it("钉住组行后，当前项再变化照常 follow 把它滚进可视区", () => {
    const questions = bigFixture();
    const { nav, update } = renderNav(questions, LAST);
    nav.scrollTop = FAR_SCROLL_TOP;
    fireEvent.scroll(nav);
    const group = measureNav(nav).rows.find(
      (row) => row.el.dataset.testid === NAV_GROUP_TEST_ID,
    )!.el;
    fireEvent.click(group);
    update(questions, LAST - 1);
    const active = activeRows(nav);
    expect(active.map(labelOf)).toEqual([`问题 ${LAST - 1}`]);
  });

  it("当前项在组旁：展开 / 收起后高亮恰好一个，滚动位置不变", () => {
    const { nav, scrollToQuestion } = renderNav(SMALL, 0);
    const group = screen.getByTestId(NAV_GROUP_TEST_ID);
    fireEvent.click(group);
    expect(activeRows(nav).map(labelOf)).toEqual(["问题 0"]);
    expect(nav.scrollTop).toBe(0);
    fireEvent.click(group);
    expect(activeRows(nav).map(labelOf)).toEqual(["问题 0"]);
    expect(nav.scrollTop).toBe(0);
    expect(scrollToQuestion).not.toHaveBeenCalled();
  });

  it("当前项在组内：收起后组行代替它高亮，再展开回到成员行，始终恰好一个", () => {
    const { nav } = renderNav(SMALL, 2);
    const group = screen.getByTestId(NAV_GROUP_TEST_ID);
    expect(activeRows(nav).map(labelOf)).toEqual(["来信 2"]);
    fireEvent.click(group);
    expect(activeRows(nav)).toEqual([group]);
    fireEvent.click(group);
    expect(activeRows(nav).map(labelOf)).toEqual(["来信 2"]);
  });
});

describe("组行钉位几何", () => {
  it("groupRowTop 按组首 id 找组行顶边，没有这个组时为 null", () => {
    const rows: NavRow[] = [
      { kind: NAV_ROW_KIND.QUESTION, idx: 0, key: "t0" },
      {
        kind: NAV_ROW_KIND.GROUP,
        idx: 1,
        run: { first: 1, last: 3, id: "t1", tone: NAV_GROUP_TONE.PEER },
        expanded: false,
        key: "group:t1",
      },
    ];
    const layout = buildNavRowLayout(rows, 4);
    expect(groupRowTop(layout, "t1")).toBe(NAV_PADDING_BLOCK + layout.offsets[1]);
    expect(groupRowTop(layout, "missing")).toBeNull();
  });

  it("pinnedScrollTop 保持行距可视区顶的距离，并夹在可滚范围内", () => {
    expect(pinnedScrollTop(500, 100, 2000, 400)).toBe(400);
    expect(pinnedScrollTop(50, 100, 2000, 400)).toBe(0);
    expect(pinnedScrollTop(1900, 0, 2000, 400)).toBe(1600);
    expect(pinnedScrollTop(100, 0, 300, 400)).toBe(0);
  });
});
