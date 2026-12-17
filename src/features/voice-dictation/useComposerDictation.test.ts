// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceInputEvent } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { useComposerDictation, type ComposerDictationWiring } from "./useComposerDictation";
import { resetVoiceCapabilityForTests } from "./voiceCapabilityStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const handlers = vi.hoisted(() => [] as Array<(event: { payload: unknown }) => void>);

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: (_name: string, handler: (event: { payload: unknown }) => void) => {
    handlers.push(handler);
    return Promise.resolve(() => {
      handlers.splice(handlers.indexOf(handler), 1);
    });
  },
}));

function emit(kind: VoiceInputEvent["kind"]) {
  const payload: VoiceInputEvent = {
    sessionId: "s1",
    kind,
    text: "",
    level: 0,
    elapsedMs: 0,
    code: null,
    segment: null,
    remainingMs: null,
  };
  act(() => handlers.forEach((handler) => handler({ payload })));
}

function key(name: string): React.KeyboardEvent<HTMLDivElement> {
  return {
    key: name,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    keyCode: 0,
    which: 0,
    nativeEvent: { isComposing: false },
    preventDefault: vi.fn(),
  } as unknown as React.KeyboardEvent<HTMLDivElement>;
}

function calls(cmd: string) {
  return invokeCmdMock.mock.calls.filter(([name]) => name === cmd);
}

function wiring(threadId: string): ComposerDictationWiring {
  return {
    threadId,
    composingRef: { current: false },
    handleSend: vi.fn(),
    handleKeyDown: vi.fn(),
    handleInput: vi.fn(),
  };
}

async function setup() {
  const editable = document.createElement("div");
  const composer = wiring("t1");
  const hook = renderHook(
    (props: { composer: ComposerDictationWiring }) =>
      useComposerDictation({
        enabled: true,
        editableRef: { current: editable },
        syncFromDom: () => editable.textContent ?? "",
        composer: props.composer,
      }),
    { initialProps: { composer } },
  );
  await waitFor(() => expect(handlers).toHaveLength(1));
  return { ...hook, composer };
}

async function startRecording(result: { current: ReturnType<typeof useComposerDictation> }) {
  await act(() => result.current.dictation.start());
  emit("ready");
}

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockImplementation((cmd: string) =>
    Promise.resolve(cmd === CMD.VOICE_ASR_CAPABILITY ? { available: true } : { sessionId: "s1" }),
  );
  handlers.length = 0;
  resetVoiceCapabilityForTests();
});

describe("useComposerDictation", () => {
  it("leaves keys alone while idle", async () => {
    const { result } = await setup();
    const enter = key("Enter");
    expect(result.current.handleKey(enter, false)).toBe(false);
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });

  it("Enter while recording waits for the last segment, then sends with the same key", async () => {
    const { result, composer } = await setup();
    await startRecording(result);
    const enter = key("Enter");
    act(() => {
      expect(result.current.handleKey(enter, false)).toBe(true);
    });
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(calls(CMD.VOICE_INPUT_STOP)).toHaveLength(1);
    expect(composer.handleKeyDown).not.toHaveBeenCalled();
    emit("ended");
    expect(composer.handleKeyDown).toHaveBeenCalledWith(enter);
  });

  it("does not take Enter while a suggestion menu is open", async () => {
    const { result } = await setup();
    await startRecording(result);
    expect(result.current.handleKey(key("Enter"), true)).toBe(false);
  });

  it("Escape cancels dictation", async () => {
    const { result } = await setup();
    await startRecording(result);
    await act(async () => {
      expect(result.current.handleKey(key("Escape"), false)).toBe(true);
    });
    expect(calls(CMD.VOICE_INPUT_CANCEL)).toHaveLength(1);
    expect(result.current.dictation.state.phase).toBe("idle");
  });

  it("the send button waits too", async () => {
    const { result, composer } = await setup();
    await startRecording(result);
    act(() => result.current.send());
    expect(composer.handleSend).not.toHaveBeenCalled();
    emit("ended");
    expect(composer.handleSend).toHaveBeenCalledTimes(1);
  });

  it("typing counts as activity and still updates the draft", async () => {
    const { result, composer } = await setup();
    await startRecording(result);
    act(() => result.current.onInput());
    expect(calls(CMD.VOICE_INPUT_ACTIVITY)).toHaveLength(1);
    expect(composer.handleInput).toHaveBeenCalled();
  });

  it("switching threads cancels dictation", async () => {
    const { result, rerender } = await setup();
    await startRecording(result);
    await act(async () => rerender({ composer: wiring("t2") }));
    expect(calls(CMD.VOICE_INPUT_CANCEL)).toHaveLength(1);
    expect(result.current.dictation.state.phase).toBe("idle");
  });
});
