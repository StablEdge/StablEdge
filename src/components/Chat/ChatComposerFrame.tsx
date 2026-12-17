/**
 * 对话输入框外框（与对话页 `ChatComposer` 视觉对齐的通用壳）。
 *
 * 只负责 padding / 卡片阴影 / 边框；内部输入区与 action bar 由调用方注入，
 * 避免 Builder / general 各自复制一套样式。外框样式见 `composerClasses`，
 * 气泡编辑态、排队编辑态用的是同一套。
 */
import type { ReactNode } from "react";
import { LOCAL_FILE_DROPZONE_ATTR } from "../../platform/localFileDrag";
import {
  COMPOSER_FRAME_ATTACHED_CLASS,
  COMPOSER_FRAME_BASE_CLASS,
  COMPOSER_FRAME_BORDERLESS_CLASS,
  COMPOSER_FRAME_DRAG_CLASS,
  COMPOSER_FRAME_IDLE_CLASS,
  COMPOSER_FRAME_PADDING_CLASS,
  COMPOSER_FRAME_TRANSITION_CLASS,
} from "../../features/chat/composer/composerClasses";

const SINGLE_LINE_PADDING = { paddingTop: "0.375rem", paddingBottom: "0.375rem" } as const;

export function ChatComposerFrame({
  compact,
  isDragOver = false,
  onDragOver,
  onDragLeave,
  onDrop,
  notice,
  header,
  attachedTop,
  children,
  actionBar,
  borderless = false,
  inlineActionBar = false,
}: {
  /** 贴在输入框上沿、框外的一行（对话模式 / 用量环）。 */
  header?: ReactNode;
  /** 紧贴输入框上沿、与外框接成一体的区域（预发送队列）；为空时不渲染。 */
  attachedTop?: ReactNode;
  compact?: boolean;
  isDragOver?: boolean;
  /** 去掉卡片边框与阴影（语音面板期间只留声波，不套框）。 */
  borderless?: boolean;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  notice?: ReactNode;
  children: ReactNode;
  actionBar?: ReactNode;
  /**
   * 一行模式（P-039 第二步）：操作条只剩发送一组，和编辑区同排；上下内边距收到发送键上下各留 0.375rem。
   */
  inlineActionBar?: boolean;
}) {
  const stateClass = isDragOver
    ? COMPOSER_FRAME_DRAG_CLASS
    : borderless
      ? COMPOSER_FRAME_BORDERLESS_CLASS
      : COMPOSER_FRAME_IDLE_CLASS;
  return (
    <div className={`shrink-0 ${compact ? "p-4 pt-2" : "p-6 pt-2"}`}>
      <div className={`${compact ? "max-w-none" : "max-w-chat mx-auto"} space-y-2`}>
        {notice}
        {header}
        <div>
          {attachedTop}
          <div
            {...{ [LOCAL_FILE_DROPZONE_ATTR]: "" }}
            className={`${COMPOSER_FRAME_BASE_CLASS} ${COMPOSER_FRAME_TRANSITION_CLASS} ${COMPOSER_FRAME_PADDING_CLASS} ${stateClass} ${
              attachedTop ? COMPOSER_FRAME_ATTACHED_CLASS : ""
            }`}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            style={inlineActionBar ? SINGLE_LINE_PADDING : undefined}
          >
            {inlineActionBar ? (
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">{children}</div>
                {actionBar}
              </div>
            ) : (
              <>
                {children}
                {actionBar}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
