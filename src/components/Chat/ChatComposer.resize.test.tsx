import { createRef, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_COMPOSER_HEIGHT_STOP } from "../../features/chat/composer/composerResizeStops";
import type { ComponentProps } from "react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const seen = vi.hoisted(() => ({
  frame: {} as Record<string, unknown>,
  bar: {} as Record<string, unknown>,
  header: {} as Record<string, unknown>,
}));
vi.mock("./ChatComposerFrame", () => ({
  ChatComposerFrame: (props: {
    children: ReactNode;
    header?: ReactNode;
    actionBar?: ReactNode;
  }) => {
    seen.frame = props;
    return (
      <div>
        {props.header}
        {props.children}
        {props.actionBar}
      </div>
    );
  },
}));
vi.mock("./ChatInputActionBar", () => ({
  ChatInputActionBar: (props: Record<string, unknown>) => {
    seen.bar = props;
    return null;
  },
}));
vi.mock("./ChatInputHeaderBar", () => ({
  ChatInputHeaderBar: (props: Record<string, unknown>) => {
    seen.header = props;
    return null;
  },
}));
vi.mock("./ChatInputActionTools", () => ({ ChatInputActionTools: () => null }));
vi.mock("../../features/voice-dictation/useComposerDictation", () => ({
  useComposerDictation: () => ({
    available: false,
    dictation: null,
    send: () => undefined,
    onInput: () => undefined,
    handleKey: () => false,
  }),
}));
vi.mock("../../features/chat/screenshot/useComposerScreenshot", () => ({
  useComposerScreenshot: () => undefined,
}));
vi.mock("../../features/chat/capability-mention/menu/CapabilitySuggestMenu", () => ({
  CapabilitySuggestMenu: () => null,
}));
vi.mock("./MentionSuggestMenu", () => ({ MentionSuggestMenu: () => null }));
vi.mock("./EditableTextContextMenu", () => ({
  useEditableTextContextMenu: () => ({ onContextMenu: () => undefined, menuElement: null }),
}));
vi.mock("./useAnimatedHeight", () => ({ useAnimatedHeight: () => () => undefined }));
vi.mock("../../features/chat/composer/ComposerEditable", () => ({
  ComposerEditable: ({ className, style }: { className?: string; style?: object }) => (
    <div data-testid="composer-editable" className={className} style={style} />
  ),
}));
vi.mock("../../features/plugin-workspace/PluginBindingChips", () => ({
  PluginBindingChips: () => null,
}));
vi.mock("../../features/thread-worktree/ThreadWorktreeBar", () => ({
  ThreadWorktreeBar: () => null,
}));
vi.mock("../../features/side-ask/sideAsk", () => ({ useSideAskSeed: () => undefined }));
vi.mock("../../features/side-ask/useSideAskComposerReset", () => ({
  useSideAskComposerReset: () => undefined,
}));
vi.mock("../../features/focus/components/FocusBarSlot", () => ({ FocusBarSlot: () => null }));
vi.mock("../../features/focus/components/FocusComposerBar", () => ({
  FocusComposerBar: () => null,
}));
vi.mock("../../features/focus/useFocusComposer", () => ({
  useFocusComposer: () => ({ action: null, placeholder: null, history: null, modal: null }),
}));
vi.mock("../../features/subagent-dialog/useSubagentComposer", () => ({
  useSubagentComposer: () => ({
    mode: null,
    placeholder: null,
    actionBar: null,
    handleKeyDown: () => false,
  }),
}));

import { ChatComposer } from "./ChatComposer";

type Props = ComponentProps<typeof ChatComposer>;

function renderComposer(rawText: string, overrides: Partial<Props> = {}) {
  const noop = () => undefined;
  const props = {
    variant: "builder",
    compact: false,
    editableRef: createRef<HTMLDivElement>(),
    rawText,
    composingRef: { current: false },
    attachedFiles: [],
    setAttachedFiles: noop,
    isCopyingFiles: false,
    isDragOver: false,
    handleDragOver: noop,
    handleDragLeave: noop,
    handleDrop: noop,
    syncFromDom: () => rawText,
    handleInput: noop,
    handleKeyDown: noop,
    handlePaste: noop,
    autocomplete: {
      filteredSkills: [],
      skillFilter: "",
      showSkillMenu: false,
      setShowSkillMenu: noop,
      skillMenuIdx: 0,
      setSkillMenuIdx: noop,
      skillMenuRef: createRef(),
      insertSkill: noop,
      filteredColleagues: [],
      mentionNotice: null,
      colleaguesTruncated: false,
      showMentionMenu: false,
      setShowMentionMenu: noop,
      mentionMenuIdx: 0,
      setMentionMenuIdx: noop,
      mentionMenuRef: createRef(),
      insertMention: noop,
      checkTriggers: noop,
    },
    isStreaming: false,
    hasContent: rawText.trim().length > 0,
    chatMode: "agent",
    setChatMode: noop,
    enableThinking: false,
    setEnableThinking: noop,
    handleSend: noop,
    stopStreaming: noop,
    handleFilePick: async () => undefined,
    ...overrides,
  } as unknown as Props;
  return render(<ChatComposer {...props} />);
}

// P-039（用户 12-14 15:4x 定）：「放大输入框」按钮删掉，改成拖顶边调高、记住档位。
describe("ChatComposer 拖动调高", () => {
  const setPref = vi.fn();
  beforeEach(() => {
    setPref.mockReset();
    useUiPreferences.setState({ values: {}, set: setPref } as never);
  });

  it("不再有放大按钮；有没有字都给顶边拖动条", () => {
    for (const text of ["", "一行字"]) {
      const { unmount } = renderComposer(text);
      expect(screen.queryByTestId("composer-expand-toggle")).toBeNull();
      expect(screen.getByTestId("composer-resize-grip")).toBeTruthy();
      expect(screen.getByTestId("composer-editable").className).toContain("pr-2.5");
      unmount();
    }
  });

  it("只读时没有拖动条", () => {
    renderComposer("一行字", { readOnly: true });
    expect(screen.queryByTestId("composer-resize-grip")).toBeNull();
  });

  it("默认档交给样式类，上限是原来放大后的 min(36rem, 70vh)", () => {
    renderComposer("");
    const editable = screen.getByTestId("composer-editable");
    expect(editable.style.minHeight).toBe("");
    expect(editable.style.maxHeight).toBe("min(36rem, 70vh)");
  });

  it("记住的档位写成编辑区最小高度；最高一档等于上限", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_COMPOSER_HEIGHT_STOP]: "6" } } as never);
    const { unmount } = renderComposer("");
    // jsdom 会把 calc 化简（6 * 1.6em → 9.6em），按同一环境规整后的写法比。
    const probe = document.createElement("div");
    probe.style.minHeight = "calc(6 * 1.6em)";
    expect(screen.getByTestId("composer-editable").style.minHeight).toBe(probe.style.minHeight);
    unmount();
    useUiPreferences.setState({ values: { [PREF_KEY_COMPOSER_HEIGHT_STOP]: "max" } } as never);
    renderComposer("");
    expect(screen.getByTestId("composer-editable").style.minHeight).toBe("min(36rem, 70vh)");
  });

  it("双击拖动条回默认档并记下", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_COMPOSER_HEIGHT_STOP]: "9" } } as never);
    renderComposer("一行字");
    fireEvent.doubleClick(screen.getByTestId("composer-resize-grip"));
    expect(setPref).toHaveBeenCalledWith(PREF_KEY_COMPOSER_HEIGHT_STOP, "2.5");
  });

  // P-039 第二步：默认档下面的「一行」——工具组搬到上沿，发送键和一行编辑区同排。
  it("主输入框记着一行时：工具组交给上沿，操作条只留发送并同排，编辑区固定一行", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_COMPOSER_HEIGHT_STOP]: "single" } } as never);
    renderComposer("", { variant: "general" });
    expect(seen.header.tools).toBeTruthy();
    expect(seen.bar.hideTools).toBe(true);
    expect(seen.frame.inlineActionBar).toBe(true);
    const editable = screen.getByTestId("composer-editable");
    expect(editable.style.minHeight).toBe("1.6em");
    expect(editable.style.maxHeight).toBe("1.6em");
  });

  it("默认档工具组留在框内；没有上沿的输入框（Builder）记着一行也按默认档", () => {
    const { unmount } = renderComposer("", { variant: "general" });
    expect(seen.header.tools).toBeUndefined();
    expect(seen.bar.hideTools).toBe(false);
    expect(seen.frame.inlineActionBar).toBe(false);
    unmount();
    useUiPreferences.setState({ values: { [PREF_KEY_COMPOSER_HEIGHT_STOP]: "single" } } as never);
    renderComposer("");
    expect(seen.bar.hideTools).toBe(false);
    expect(screen.getByTestId("composer-editable").style.maxHeight).toBe("min(36rem, 70vh)");
  });
});
