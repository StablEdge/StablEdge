import { Columns2, History, Layers, MessageSquare, Plus, Search } from "../../../shared/ui/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { USAGE_INTRO_TARGET_CHAT, USAGE_INTRO_TARGET_EDITOR_TOGGLE } from "../constants";
import { EditorPaneIcon } from "../../chat/layout-toolbar/EditorPaneIcon";
import { EDITOR_SIDE_RIGHT } from "../../chat/layout-toolbar/constants";
import {
  ARTIFACT_ENTRY_BUTTON_CLASS,
  ARTIFACT_ENTRY_ICON_SIZE,
  ARTIFACT_ENTRY_OFFSET_PX,
} from "../../agent-outputs/drawerConstants";
import { useTranslation } from "react-i18next";
import { DemoComposer } from "./DemoComposer";
import { ChatPaneSkeleton } from "../skeletons/ChatPaneSkeleton";
import type { IntroDemoPhase } from "../useIntroDemoPhase";
import { WorkspaceTabBar } from "../../../shared/ui/WorkspaceTabBar";
import {
  MarkdownErrorBoundary,
  markdownComponents,
  markdownDomPurifyConfig,
} from "../../../components/Chat/markdownConfig";

const DEMO_THREAD_ID = "demo-thread";

const DEMO_MESSAGES = [
  { role: "user" as const, key: "demo.messages.user" },
  { role: "assistant" as const, key: "demo.messages.assistant" },
];

function DemoUserBubble({ content }: { content: string }) {
  return (
    <div className="group/bubble relative flex gap-3">
      <div className="min-w-0 relative flex-1">
        <div className="w-full rounded-lg bg-surface-active px-5 py-3">
          <div className="leading-relaxed whitespace-pre-wrap text-fg">{content}</div>
        </div>
      </div>
    </div>
  );
}

function DemoAssistantBubble({ content }: { content: string }) {
  return (
    <div className="group/bubble relative flex gap-3">
      <div className="min-w-0 relative w-full">
        <div className="sd-prose text-fg">
          <MarkdownErrorBoundary fallback={<div className="whitespace-pre-wrap">{content}</div>}>
            <XMarkdown
              content={content}
              components={markdownComponents}
              dompurifyConfig={markdownDomPurifyConfig}
            />
          </MarkdownErrorBoundary>
        </div>
      </div>
    </div>
  );
}

const TAB_ACTION_CLASS = "flex h-7 w-7 items-center justify-center rounded text-fg-muted";

/** 标签栏右侧：视觉对齐真实对话栏（查找、历史、向右拆分、新建对话）。 */
function DemoTabActions() {
  return (
    <>
      <div className={TAB_ACTION_CLASS}>
        <Search size={15} />
      </div>
      <div className={TAB_ACTION_CLASS}>
        <History size={15} />
      </div>
      <div className={TAB_ACTION_CLASS}>
        <Columns2 size={15} />
      </div>
      <div className="flex h-7 w-7 items-center justify-center rounded bg-brand text-on-accent">
        <Plus size={15} />
      </div>
    </>
  );
}

/**
 * 对话视图右上角：编辑器开关 + 产物入口，视觉对齐 `ChatViewToolbar` / `ArtifactEntryBar`。
 * 编辑器开关是「打开编辑器」一步高亮的入口。
 */
function DemoViewToolbar() {
  return (
    <div
      className="absolute z-10 flex items-center gap-1"
      style={{ top: ARTIFACT_ENTRY_OFFSET_PX, right: ARTIFACT_ENTRY_OFFSET_PX }}
    >
      <div
        data-usage-intro-target={USAGE_INTRO_TARGET_EDITOR_TOGGLE}
        className={ARTIFACT_ENTRY_BUTTON_CLASS}
      >
        <EditorPaneIcon size={ARTIFACT_ENTRY_ICON_SIZE} side={EDITOR_SIDE_RIGHT} />
      </div>
      <div className={ARTIFACT_ENTRY_BUTTON_CLASS}>
        <Layers size={ARTIFACT_ENTRY_ICON_SIZE} />
      </div>
    </div>
  );
}

/** 导览 Demo 对话面板：视觉对齐 `ChatView` + `ChatThreadView`。 */
export function DemoChatPanel({ phase }: { phase: IntroDemoPhase }) {
  const { t } = useTranslation("usage-intro");

  return (
    <div data-conversation-pane className="h-full min-w-0 flex-1">
      <main
        data-demo
        data-usage-intro-target={USAGE_INTRO_TARGET_CHAT}
        className="flex h-full flex-col overflow-hidden rounded-lg bg-surface text-fg pointer-events-none select-none"
      >
        <WorkspaceTabBar
          tabs={[
            {
              id: DEMO_THREAD_ID,
              title: t("demo.chatTab"),
              active: true,
              icon: <MessageSquare size={13} className="shrink-0 text-fg-muted" />,
            },
          ]}
          onSelect={() => {}}
          onClose={() => {}}
          closeTitle={t("demo.closeTab")}
          rightActions={<DemoTabActions />}
        />

        <div className="relative flex-1 min-h-0 flex flex-col">
          <DemoViewToolbar />
          {phase === "skeleton" ? (
            <ChatPaneSkeleton />
          ) : (
            <>
              <div className="relative flex-1 min-h-0">
                <div className="absolute inset-0 overflow-y-auto px-6 py-8">
                  <div className="max-w-3xl mx-auto space-y-6">
                    {DEMO_MESSAGES.map((msg, index) =>
                      msg.role === "user" ? (
                        <DemoUserBubble key={index} content={t(msg.key)} />
                      ) : (
                        <DemoAssistantBubble key={index} content={t(msg.key)} />
                      ),
                    )}
                  </div>
                </div>
              </div>
              <DemoComposer />
            </>
          )}
        </div>
      </main>
    </div>
  );
}
