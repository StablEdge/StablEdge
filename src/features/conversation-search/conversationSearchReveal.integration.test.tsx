// @vitest-environment jsdom
/**
 * 全局搜索点选结果 → 分页历史对话里定位到旧段落：requestReveal 不带 ordinal，
 * 落地一次即消费；切出再切入不再滚动、不再闪现底色。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useChatStore } from "../../stores/chatStore";
import { JUMP_HIGHLIGHT_ATTR } from "../jump-highlight/constants";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";
import {
  PAGED_THREAD,
  frames,
  installScrollGeometry,
  lockSpy,
  mounted,
  scrollIntoView,
  seedPagedThread,
  segmentId,
} from "../conversation-find/__tests__/pagedRevealFixture";
import { PagedHarness } from "../conversation-find/__tests__/pagedRevealHarness";
import { ConversationSearchModal } from "./ConversationSearchModal";
import { useConversationSearchStore } from "./conversationSearchStore";
import type { GroupedSearchProject } from "./searchGrouping";

/** 搜索命中的早期段落（在渲染页下界之前）。 */
const HIT_SEQ = 41;
const HIT_TITLE = "历史对话命中";
const HIT_UPDATED_AT = 1;
const HIT_GROUPS: GroupedSearchProject[] = [
  {
    key: "global",
    name: "global",
    items: [
      {
        threadId: PAGED_THREAD,
        segmentId: segmentId(HIT_SEQ),
        title: HIT_TITLE,
        updatedAt: HIT_UPDATED_AT,
      },
    ],
  },
];

vi.mock("../../stores/uiPreferencesStore", () => {
  const state = { values: {} as Record<string, string>, loaded: false };
  const useUiPreferences = (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(state) : state;
  useUiPreferences.subscribe = () => () => {};
  useUiPreferences.getState = () => state;
  return { useUiPreferences };
});
vi.mock("../../components/editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, { getState: () => ({}) }),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("./useConversationSearch", () => ({
  useConversationSearch: () => ({ loading: false, groups: HIT_GROUPS, error: false }),
}));
vi.mock("./useCapabilitySearch", () => ({
  useCapabilitySearch: () => ({ settings: [], plugins: [], skills: [], loading: false }),
}));
vi.mock("./FilterDropdown", () => ({
  FilterDropdown: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));

function request() {
  return useConversationFindStore.getState().revealByThread[PAGED_THREAD];
}

beforeAll(async () => {
  await initI18n("zh-CN");
  installScrollGeometry();
});

beforeEach(() => {
  vi.useFakeTimers();
  seedPagedThread();
  useConversationSearchStore.setState({ isOpen: true });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("global search reveal on a paged history thread", () => {
  it("consumes the ordinal-less request once it lands and does not scroll again on switch-back", () => {
    const view = render(
      <>
        <ConversationSearchModal />
        <PagedHarness active />
      </>,
    );
    fireEvent.click(screen.getByText(HIT_TITLE));
    expect(useChatStore.getState().switchThread).toHaveBeenCalledWith(PAGED_THREAD, "search");
    expect(request()).toMatchObject({ segmentId: segmentId(HIT_SEQ), ordinal: undefined });
    frames();
    expect(mounted(HIT_SEQ)).toBe(true);
    expect(request()?.consumed).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(lockSpy).toHaveBeenCalledTimes(1);

    // 切出再切入：已消费的请求不再定位、不再锁贴底、不再闪现底色。
    view.rerender(<PagedHarness active={false} />);
    frames();
    view.rerender(<PagedHarness active />);
    frames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(lockSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(`[${JUMP_HIGHLIGHT_ATTR}]`)).toHaveLength(0);
  });
});
