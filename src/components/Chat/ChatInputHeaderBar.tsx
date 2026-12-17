import { memo, type ReactNode } from "react";
import { ChatModeSelector } from "./ChatModeSelector";
import { ChatProjectSelector } from "./ChatProjectSelector";
import { ChatSafetySelector } from "./ChatSafetySelector";
import { ChatCapabilityPicker } from "./ChatSkillPluginPickers";
import { UsageRing } from "./UsageRing";
import type { UiChatMode } from "../../stores/chatStore";
import { DRAFT_FOCUS_KEY, useFocusStore } from "../../features/focus/focusStore";
import { CHAT_HEADER_CHIP_SOLID } from "./dropdownStyles";
import { ChatThreadMemoryButton } from "../../features/chat/thread-memory/ChatThreadMemoryButton";

const SOLID_CHIP_CLASS = `${CHAT_HEADER_CHIP_SOLID} flex`;

/**
 * 输入框上沿（框外）：左侧安全确认、对话模式与所属项目，右侧本对话记忆与上下文用量环；
 * 一行模式时右侧最前面多一组从框内搬上来的工具。
 * memo：编辑气泡每次按键都会重渲染，这里的选择器与用量环与输入内容无关。
 */
export const ChatInputHeaderBar = memo(function ChatInputHeaderBar({
  threadId,
  chatMode,
  setChatMode,
  showProject = false,
  onPickSkill,
  solid = false,
  className = "",
  tools,
}: {
  threadId?: string | null;
  chatMode: UiChatMode;
  setChatMode: (mode: UiChatMode) => void;
  /** 只在主输入框显示；编辑已发送消息时对话必然已锁定项目，不必重复展示。 */
  showProject?: boolean;
  /** 主输入框传入：项目旁显示「能力」（技能 / 插件）选择，选中的技能以 chip 插入输入框。 */
  onPickSkill?: (name: string) => void;
  /**
   * 模式与用量环常驻底色：编辑气泡位于 sticky 置顶区，没有实底，
   * 流式输出的文字滚到下面时会和这两个控件叠在一起。
   */
  solid?: boolean;
  className?: string;
  /** 一行模式（P-039 第二步）从框内搬上来的工具组（附件、模型、思考、截图），放在右侧最前面。 */
  tools?: ReactNode;
}) {
  const focusing = useFocusStore((s) => Boolean(s.sessionByThread[threadId ?? DRAFT_FOCUS_KEY]));
  return (
    <div className={`flex min-w-0 select-none items-center justify-between gap-2 ${className}`}>
      <div className="flex min-w-0 items-center gap-1">
        <span className={solid ? SOLID_CHIP_CLASS : "contents"}>
          <ChatSafetySelector threadId={threadId} editing={solid} />
        </span>
        <span className={solid ? SOLID_CHIP_CLASS : "contents"}>
          <ChatModeSelector value={chatMode} onChange={setChatMode} locked={focusing} />
        </span>
        {showProject && <ChatProjectSelector threadId={threadId} />}
        {onPickSkill && <ChatCapabilityPicker threadId={threadId} onPickSkill={onPickSkill} />}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {tools ? (
          <div data-testid="composer-header-tools" className="mr-1 flex items-center gap-1.5">
            {tools}
          </div>
        ) : null}
        {/* 本对话记忆只在主输入框（与项目选择同一开关）且对话已建立时显示；草稿还没有 thread。 */}
        {showProject && threadId && <ChatThreadMemoryButton threadId={threadId} />}
        <span className={solid ? SOLID_CHIP_CLASS : "contents"}>
          <UsageRing threadId={threadId} />
        </span>
      </div>
    </div>
  );
});
