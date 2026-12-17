/**
 * 回归：按页面获焦重锚时，菜单、弹层、草稿 onBlur 看不到这次转移；用户在间隔里真的点了外面，
 * 弹层照常关闭、onBlur 照常提交。
 *
 * 用真实定时器 + 手动帧：user-event 依赖真实定时器，手动帧保证间隔一直开着直到测试推进。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: () => undefined,
}));
vi.mock("../../features/chat/composer/menuPaste", () => ({
  installAppClipboardMirror: vi.fn(),
  readClipboardAsPasteEvent: vi.fn(),
}));

import { useEditableTextContextMenu } from "../../components/Chat/EditableTextContextMenu";
import { SkillSuggestMenu } from "../../components/Chat/SkillSuggestMenu";
import { initI18n } from "../../i18n";
import { DropdownShell } from "../../shared/ui/overlay";
import { IME_REANCHOR_GAP_FRAMES, IME_REANCHOR_TRIGGER_FRAMES } from "./constants";
import { createManualFrames, pageFocus } from "./imeAnchorTestUtils";
import { installImeReanchorGuard } from "./imeReanchor";
import { isImeReanchoring } from "./reanchorFlag";

/** 兜底定时器放到测试时长之外：间隔只由手动帧推进。 */
const FALLBACK_OUT_OF_REACH_MS = 60_000;

let uninstall: (() => void) | null = null;
let frames = createManualFrames();

function flushFrames(count: number) {
  for (let i = 0; i < count; i += 1) frames.flush();
}

/** 页面获焦并走到 blur 之后，停在间隔里。 */
function enterGap() {
  pageFocus();
  flushFrames(IME_REANCHOR_TRIGGER_FRAMES);
  expect(isImeReanchoring()).toBe(true);
}

/** 完整走一次重锚，并让弹层可能排进微任务的关闭落地。 */
async function reanchorOnce() {
  enterGap();
  flushFrames(IME_REANCHOR_GAP_FRAMES);
  expect(isImeReanchoring()).toBe(false);
  await act(async () => {});
}

function EditableHarness() {
  const editableRef = useRef<HTMLDivElement>(null);
  const menu = useEditableTextContextMenu({ editableRef });
  return (
    <div>
      <div
        ref={editableRef}
        contentEditable
        suppressContentEditableWarning
        aria-label="editable"
        onContextMenu={menu.onContextMenu}
      >
        hello
      </div>
      {menu.menuElement}
    </div>
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  frames = createManualFrames();
  uninstall = installImeReanchorGuard({
    win: window,
    frame: frames.schedule,
    gapFallbackMs: FALLBACK_OUT_OF_REACH_MS,
  });
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
});

describe("重锚不关闭菜单与弹层", () => {
  it("/ 技能菜单开着时切回窗口，菜单不被关闭", async () => {
    const onClose = vi.fn();
    render(
      <div>
        <div contentEditable suppressContentEditableWarning aria-label="composer" tabIndex={0}>
          /sk
        </div>
        <SkillSuggestMenu
          open
          skills={[{ name: "skill-a", description: "", enabled: true }]}
          activeIdx={0}
          panelRef={{ current: null }}
          onActiveIdxChange={vi.fn()}
          onPick={vi.fn()}
          onClose={onClose}
        />
      </div>,
    );
    const composer = screen.getByLabelText("composer");
    act(() => composer.focus());
    await reanchorOnce();
    expect(document.activeElement).toBe(composer);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("输入框右键菜单开着时切回窗口，菜单还在", async () => {
    render(<EditableHarness />);
    const editable = screen.getByLabelText("editable");
    act(() => editable.focus());
    fireEvent.contextMenu(editable, { clientX: 40, clientY: 50 });
    expect(await screen.findByTestId("editable-text-context-menu")).toBeInTheDocument();
    await reanchorOnce();
    expect(document.activeElement).toBe(editable);
    expect(screen.getByTestId("editable-text-context-menu")).toBeInTheDocument();
  });

  it("下拉面板里的输入框重锚后面板还开着；间隔里点外面仍会关闭", async () => {
    const onOpenChange = vi.fn();
    render(
      <DropdownShell open onOpenChange={onOpenChange}>
        <input aria-label="filter" />
      </DropdownShell>,
    );
    const filter = await screen.findByLabelText("filter");
    act(() => filter.focus());
    await reanchorOnce();
    expect(document.activeElement).toBe(filter);
    expect(onOpenChange).not.toHaveBeenCalled();

    const user = userEvent.setup();
    enterGap();
    await user.click(document.body);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalled());
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
    expect(isImeReanchoring()).toBe(false);
    expect(document.activeElement).not.toBe(filter);
  });
});

describe("草稿 onBlur", () => {
  it("重锚期间不触发；间隔里用户点了别处则恰好触发一次", async () => {
    const onBlur = vi.fn();
    render(<textarea aria-label="draft" onBlur={onBlur} />);
    const draft = screen.getByLabelText("draft");
    act(() => draft.focus());
    await reanchorOnce();
    expect(document.activeElement).toBe(draft);
    expect(onBlur).not.toHaveBeenCalled();

    enterGap();
    fireEvent.pointerDown(document.body);
    flushFrames(IME_REANCHOR_GAP_FRAMES);
    expect(document.activeElement).not.toBe(draft);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });
});
