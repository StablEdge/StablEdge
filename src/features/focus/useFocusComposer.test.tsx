import { act, fireEvent, render, screen } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UI_MODE_FOCUS } from "../../entities/chat/modeTiers";
import type { UiChatMode } from "../../stores/chatStore";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

import { focusConfig, useFocusStore, type FocusConfig } from "./focusStore";
import { useFocusComposer } from "./useFocusComposer";

function Harness({ mode, threadId }: { mode: UiChatMode; threadId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [rawText, setRawText] = useState("");
  const syncFromDom = useCallback(() => {
    const text = ref.current?.textContent ?? "";
    setRawText(text);
    return text;
  }, []);
  useFocusComposer({
    enabled: true,
    threadId,
    chatMode: mode,
    editableRef: ref,
    rawText,
    syncFromDom,
  });
  return <div ref={ref} data-testid="box" contentEditable onInput={syncFromDom} />;
}

const box = () => screen.getByTestId("box");
const type = (text: string) => {
  box().textContent = text;
  fireEvent.input(box());
};
const draftOf = (threadKey: string) =>
  focusConfig(useFocusStore.getState(), threadKey).draftPrompt ?? "";

const initial = useFocusStore.getState();

function seed(configByThread: Record<string, FocusConfig>, hydrated = true) {
  useFocusStore.setState({ ...initial, hydrated, configByThread }, true);
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
});

describe("useFocusComposer draft", () => {
  it("waits for the saved settings before touching the input box", () => {
    seed({ t1: { targets: [], systemPrompt: "", draftPrompt: "存着的" } }, false);
    const view = render(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    expect(box().textContent).toBe("");
    act(() => useFocusStore.setState({ hydrated: true }));
    view.rerender(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    expect(box().textContent).toBe("存着的");
    expect(draftOf("t1")).toBe("存着的");
  });

  it("saves what is typed, clears the box when leaving focus mode and restores it on return", () => {
    seed({});
    const view = render(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    type("盯着终端");
    expect(draftOf("t1")).toBe("盯着终端");

    view.rerender(<Harness mode="agent" threadId="t1" />);
    expect(box().textContent).toBe("");
    expect(draftOf("t1")).toBe("盯着终端");

    view.rerender(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    expect(box().textContent).toBe("盯着终端");
  });

  it("falls back to the last started prompt when there is no draft", () => {
    seed({ t1: { targets: [], systemPrompt: "上次开始用的", draftPrompt: "" } });
    render(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    expect(box().textContent).toBe("上次开始用的");
  });

  it("follows the draft when it is changed elsewhere (a version is applied)", () => {
    seed({ t1: { targets: [], systemPrompt: "", draftPrompt: "旧" } });
    render(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    act(() => useFocusStore.getState().setDraftPrompt("t1", "历史版本里的"));
    expect(box().textContent).toBe("历史版本里的");
  });

  it("swaps in the other conversation's draft when switching conversations", () => {
    seed({
      t1: { targets: [], systemPrompt: "", draftPrompt: "一号" },
      t2: { targets: [], systemPrompt: "", draftPrompt: "二号" },
    });
    const view = render(<Harness mode={UI_MODE_FOCUS} threadId="t1" />);
    expect(box().textContent).toBe("一号");
    view.rerender(<Harness mode={UI_MODE_FOCUS} threadId="t2" />);
    expect(box().textContent).toBe("二号");
    expect(draftOf("t1")).toBe("一号");
  });
});
