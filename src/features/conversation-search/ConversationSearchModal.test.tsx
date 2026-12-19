import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityHit } from "./capabilitySearch";
import { ConversationSearchModal } from "./ConversationSearchModal";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  switchThread: vi.fn(),
  requestReveal: vi.fn(),
  openCapabilityHit: vi.fn(),
  capabilities: {
    settings: [] as CapabilityHit[],
    plugins: [] as CapabilityHit[],
    skills: [] as CapabilityHit[],
    loading: false,
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("./conversationSearchStore", () => ({
  useConversationSearchStore: (
    selector: (state: { isOpen: boolean; close: () => void }) => unknown,
  ) => selector({ isOpen: true, close: mocks.close }),
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (state: { switchThread: () => void }) => unknown) =>
    selector({ switchThread: mocks.switchThread }),
}));
vi.mock("../conversation-find/conversationFindStore", () => ({
  useConversationFindStore: (selector: (state: { requestReveal: () => void }) => unknown) =>
    selector({ requestReveal: mocks.requestReveal }),
}));
vi.mock("../../stores/workspaceStore", () => {
  const state = { state: { workspaces: [] } };
  const useWorkspaceStore = (selector: (value: typeof state) => unknown) => selector(state);
  useWorkspaceStore.getState = () => state;
  return { useWorkspaceStore };
});
vi.mock("./useConversationSearch", () => ({
  useConversationSearch: () => ({ loading: false, groups: [], error: false }),
}));
vi.mock("./useCapabilitySearch", () => ({
  useCapabilitySearch: () => mocks.capabilities,
}));
vi.mock("./openCapabilityHit", () => ({ openCapabilityHit: mocks.openCapabilityHit }));
vi.mock("./FilterDropdown", () => ({
  FilterDropdown: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));

const LANGUAGE_HIT: CapabilityHit = {
  kind: "setting",
  key: "general.language.title",
  target: "general",
  title: "Language",
  subtitle: "General",
};
const SKILL_HITS: CapabilityHit[] = ["a", "b", "c", "d", "e"].map((name) => ({
  kind: "skill",
  key: name,
  target: name,
  title: `skill-${name}`,
  subtitle: "",
}));

beforeEach(() => {
  mocks.close.mockClear();
  mocks.openCapabilityHit.mockClear();
  mocks.capabilities = { settings: [], plugins: [], skills: [], loading: false };
});

describe("ConversationSearchModal", () => {
  it("uses the custom workspace size and semantic search field", () => {
    render(<ConversationSearchModal />);

    const dialog = screen.getByRole("dialog", { name: /search\.title/ });
    expect(dialog.firstElementChild).toHaveClass("w-[720px]", "h-[78vh]");
    expect(screen.getByRole("textbox")).toHaveClass("bg-surface");
    expect(screen.getByText("search.emptyAll")).toBeInTheDocument();
  });

  it("closes with Escape", () => {
    render(<ConversationSearchModal />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(mocks.close).toHaveBeenCalled();
  });

  it("stacks capability sections under All while searching and opens the picked one", () => {
    mocks.capabilities = {
      settings: [LANGUAGE_HIT],
      plugins: [],
      skills: SKILL_HITS,
      loading: false,
    };
    render(<ConversationSearchModal />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "q" } });

    expect(screen.getByText("Language")).toBeInTheDocument();
    expect(screen.getByText("skill-d")).toBeInTheDocument();
    expect(screen.queryByText("skill-e")).toBeNull();

    fireEvent.click(screen.getByText("Language"));
    expect(mocks.openCapabilityHit).toHaveBeenCalledWith(LANGUAGE_HIT);
    expect(mocks.close).toHaveBeenCalled();
  });

  it("switches to a category tab via View all and hides conversation filters there", () => {
    mocks.capabilities = { settings: [], plugins: [], skills: SKILL_HITS, loading: false };
    render(<ConversationSearchModal />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "q" } });

    fireEvent.click(screen.getByText("search.viewAll"));
    expect(screen.getByRole("tab", { name: /search\.category\.skills/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("skill-e")).toBeInTheDocument();
    expect(screen.getByText("search.filterProject").parentElement).toHaveClass("hidden");
  });

  it("shows a per-category empty state", () => {
    render(<ConversationSearchModal />);
    fireEvent.click(screen.getByRole("tab", { name: /search\.category\.plugins/ }));
    expect(screen.getByText("search.emptyCategory")).toBeInTheDocument();
  });
});
