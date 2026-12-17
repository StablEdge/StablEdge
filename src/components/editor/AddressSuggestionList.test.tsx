import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBrowserHistoryStore } from "../../stores/browserHistoryStore";
import { AddressSuggestionList } from "./AddressSuggestionList";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => "[]"),
}));

describe("AddressSuggestionList", () => {
  beforeEach(() => {
    useBrowserHistoryStore.setState({
      entries: [
        {
          url: "https://portal-layer-test.example.com",
          title: "Portal layer test",
          ts: Date.now(),
        },
      ],
      stats: [],
      loaded: true,
    });
  });

  afterEach(() => {
    useBrowserHistoryStore.setState({ entries: [], stats: [], loaded: false });
  });

  it("将建议面板 Portal 到页面根节点并使用高层级浮层", async () => {
    const onPick = vi.fn();
    render(
      <div data-testid="local-host">
        <AddressSuggestionList query="portal-layer-test" open onPick={onPick} />
      </div>,
    );

    const suggestion = await screen.findByTitle("https://portal-layer-test.example.com");
    expect(screen.getByTestId("local-host")).not.toContainElement(suggestion);

    const panel = suggestion.closest('[role="listbox"]');
    expect(panel).toHaveClass("z-[10002]", "bg-surface-overlay");
    expect(panel).toHaveAttribute("data-browser-address-suggestions", "true");

    fireEvent.pointerDown(suggestion);
    fireEvent.click(suggestion);
    expect(onPick).toHaveBeenCalledWith("https://portal-layer-test.example.com");
  });
});
