import type { ReactNode } from "react";
import { CHAT_WORKSPACE_PANE_FRAME_CLASS } from "../chat-workspace/constants";
import { PaneSplitter } from "../../shared/ui/PaneSplitter";
import {
  USAGE_INTRO_TARGET_EDITOR,
  USAGE_INTRO_TARGET_FILE,
  USAGE_INTRO_TESTID,
} from "./constants";
import { introDemoPanes } from "./demoPanes";
import { useIntroStore } from "./introStore";
import { DemoFilePanel } from "./demo/DemoFilePanel";
import { DemoChatPanel } from "./demo/DemoChatPanel";
import { DemoEditorPanel } from "./demo/DemoEditorPanel";
import { useIntroDemoPhase } from "./useIntroDemoPhase";

/** 导览 splitter 仅作视觉占位，不触发调宽。 */
function noopResizeStart(e: React.PointerEvent) {
  e.preventDefault();
}

/**
 * 三栏展开后的占比，取自默认布局树（文件 240 / 对话 540 / 编辑器 520）。
 *
 * Demo 不接真实布局树：导览期间用户改不了排布，写死默认比例比让骨架屏跟着用户的
 * 自定义排布跑更稳定，也避免与真实布局互相牵连。
 */
const DEMO_PANE_FLEX = { file: 240, conversation: 540, editor: 520 } as const;
/** 收起的栏内容按这个最小宽度排版，展开时整块滑出，而不是被挤成一条再撑开。 */
const DEMO_PANE_CONTENT_MIN_WIDTH: Record<"file" | "editor", number> = { file: 220, editor: 360 };

const PANE_TRANSITION_CLASS = "transition-[flex-grow] duration-500 ease-out";
const PANE_TARGET = { file: USAGE_INTRO_TARGET_FILE, editor: USAGE_INTRO_TARGET_EDITOR } as const;

function RevealPane({
  pane,
  shown,
  children,
}: {
  pane: "file" | "editor";
  shown: boolean;
  children: ReactNode;
}) {
  return (
    // spotlight 锚点挂在裁剪层上：滑出过程中高亮框跟着已露出的部分走。
    <div
      data-usage-intro-target={PANE_TARGET[pane]}
      data-demo-pane={pane}
      data-shown={shown ? "true" : "false"}
      aria-hidden={!shown}
      className={`flex min-w-0 overflow-hidden ${PANE_TRANSITION_CLASS}`}
      style={{ flex: `${shown ? DEMO_PANE_FLEX[pane] : 0} 1 0` }}
    >
      <div className="flex h-full w-full" style={{ minWidth: DEMO_PANE_CONTENT_MIN_WIDTH[pane] }}>
        {children}
      </div>
    </div>
  );
}

/**
 * 导览期间的 Demo 工作区：替代真实 `ChatWorkspaceShell`，展示骨架屏与静态占位内容，
 * 不读写 store / 不触发文件或对话 IO。
 *
 * 和 0.4.6 新安装的默认布局一致，一开始只有对话区；走到「打开项目文件」「打开编辑器」
 * 两步时对应的栏从两侧滑出（见 {@link introDemoPanes}）。
 */
export function UsageIntroDemoWorkspace() {
  const phase = useIntroDemoPhase();
  const stage = useIntroStore((s) => s.stage);
  const stepIndex = useIntroStore((s) => s.stepIndex);
  const panes = introDemoPanes(stage, stepIndex);

  return (
    <div
      data-testid={USAGE_INTRO_TESTID.DEMO_WORKSPACE}
      data-demo
      className="pointer-events-none flex flex-1 select-none flex-col overflow-hidden"
    >
      <div className="flex flex-1 overflow-hidden pr-2">
        <div className={CHAT_WORKSPACE_PANE_FRAME_CLASS}>
          <RevealPane pane="file" shown={panes.file}>
            <DemoFilePanel phase={phase} />
          </RevealPane>
          {panes.file && <PaneSplitter orientation="vertical" onResizeStart={noopResizeStart} />}
          <div
            className={`flex h-full min-w-0 ${PANE_TRANSITION_CLASS}`}
            style={{ flex: `${DEMO_PANE_FLEX.conversation} 1 0` }}
          >
            <DemoChatPanel phase={phase} />
          </div>
          {panes.editor && <PaneSplitter orientation="vertical" onResizeStart={noopResizeStart} />}
          <RevealPane pane="editor" shown={panes.editor}>
            <DemoEditorPanel phase={phase} />
          </RevealPane>
        </div>
      </div>
    </div>
  );
}
