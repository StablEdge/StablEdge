import type { CodeReference, OfficeReference, UiChatMode, UnattendedTurn } from "./coreTypes";
import type { ImageAttachment } from "./historyTypes";
import type { HarnessResumeProjection, StoredPlan } from "./planTypes";
import type { ChipRefOptions } from "./pluginChipTypes";
import type { PluginOriginRef, StarterOriginMeta } from "./pluginOrigin";
import type { SendRejectReason } from "./segmentMetaTypes";
import type { PeerMessageView, QuestionAnswerRef, SystemOrigin } from "../../generated/commands";
/** Send payload types. */

export interface SendMessageOptions extends ChipRefOptions, UnattendedTurn {
  /** 目标对话线程；未传时兼容旧路径，回退当前激活线程或创建新线程。 */
  threadId?: string | null;
  content: string;
  modelKey?: string;
  explicitSkills?: string[];
  imageAttachments?: ImageAttachment[];
  chatMode?: UiChatMode;
  /** 输入框里 @ 的同事用户名：只作本地判定，不下发、不写段 metadata。 */
  mentionUsers?: string[];
  /**
   * 输入框里带 uuid 的 @ 同事（同事整体方案接口 §4）：随请求下发 `mention_colleagues`，由 Agent 按意图
   * 出转发或派待办确认卡；@ 不再自动转发。不写段 metadata。
   */
  mentionColleagues?: MentionColleagueRef[];
  planContext?: StoredPlan;
  displayContent?: string;
  /**
   * 发给模型的版本（超长正文转存后的首尾片段 + 文件标签），由 `sendMessage` 内部填写；
   * 调用方不传。已填写即表示转存判定已完成，不会再次转存。
   */
  modelContent?: string;
  /** 编辑器选区结构化引用（随消息下发给 agent 作为精确代码上下文）。 */
  codeReferences?: CodeReference[];
  /** Office 选区结构化引用（Word/Excel/PPT 的段落、单元格、幻灯片上下文）。 */
  officeReferences?: OfficeReference[];
  /**
   * 深度思考开关。`true`（默认）时若带 `reasoningEffort` 则下发
   * `thinking="enabled"` + `reasoning_effort`，否则不注入由模型默认；`false`
   * 则下发 `params.thinking="disabled"` 强制关闭思考。
   */
  enableThinking?: boolean;
  /**
   * 生效的思考强度档位 id（用户显式选择优先，否则取 public-models 默认档）。
   * 模型未声明任何档位时省略。
   */
  reasoningEffort?: string;
  /**
   * Host 绑定的活动 Plugin Workspace 列表（首个为聚焦的 primary）；
   * 普通调用方不得自行构造。
   */
  pluginBindings?: PluginBindingPayload[];
  /** 压缩成功后的无用户消息续跑；history 必须含最新 summary segment。 */
  resume?: boolean;
  /** Agent Complex 后端权威快照续跑。 */
  harnessResume?: HarnessResumeProjection;
  /** 用户主动压缩：不写用户段、不调主模型，只把已完成的轮次压成摘要。与两种续跑互斥。 */
  compactOnly?: boolean;
  /**
   * 错误条「重试」（Q-86）：按这条已落盘的用户段重跑本轮，不再写新的用户段，沿用它的
   * turnId / id。由 `features/chat/errors/turnRetry` 填写，调用前已删掉失败那一轮的片段。
   */
  rerunUserSegment?: { id: string; turnId: string };
  /**
   * 系统生成的轮次（后台结论唤醒）：正文作为 foot 下发、模型不当成用户发言，用户段记
   * `metadata.systemOrigin`，也不做长文本转存。
   */
  systemOrigin?: SystemOrigin;
  /** 问题表回答轮：随请求下发 `question_answers`，并写进用户段 `metadata.questionAnswers` 供气泡画小标。 */
  questionAnswers?: QuestionAnswerRef[];
  /** 跨对话来信轮：写进用户段 `metadata.peerMessages`，气泡据此画来源与徽标。 */
  peerMessages?: PeerMessageView[];
  /**
   * Host 已登记本轮流（`agent_send_message` 注册流槽成功：首帧到达、活动流表里出现或命令
   * 正常返回）后回调一次，带本轮用户段 id；用户段此前已写入并发起落盘。来信 / 后台结论 /
   * 问题表回答的认领据此确认送达（问题表回答把这个 id 记为送达处）。不需要 id 的调用方写
   * `() => ...` 即可。
   */
  onUserSegmentSaved?: (segmentId: string) => void;
  /**
   * 发送被拒时回调一次，与 `onUserSegmentSaved` 互斥；推迟（等建对话 / 水合 / 模式提交）后
   * 重入不算拒。传了它的调用方，注册流槽之前失败时本地写入的用户段会被撤回（不留下半条）。
   * `reason` 为 `THREAD_STREAM_ACTIVE` 表示 Host 上该对话仍有活动流，应退避重投、不计失败；
   * 宿主命令报错被拒时 `errorCode` 带宿主错误码（定时轮据此区分 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`）。
   */
  onRejected?: (reason?: SendRejectReason, errorCode?: string) => void;
  /** 调用方已放弃这次发送时返回 true：推迟后重入的发送不再发出，也不再回调。 */
  isAbandoned?: () => boolean;
  /**
   * 用户在输入框直接发送（含「未发出」条重发）：送达确认前失败时撤回用户段、原文进「未发出」
   * 条（宿主 `thread_outbox`，Q-286-3）。排队出队、来信、结论等程序化发送不带。
   */
  outbox?: boolean;
  /**
   * 办公室对话的一轮：团队快照由 Host 按 thread 绑定解析，前端只带被直接点名的成员。
   * 未绑定团队的 thread 带它会被 Host 拒绝。
   */
  team?: { directMemberIds?: string[] };
  /**
   * 插件发起的 Agent Lite 轮次（Q459 契约 §6）。带它时这一轮固定按 Lite 发：忽略 `chatMode` /
   * `harnessResume`，不提交暂存切档、不消费挂起的模式边界、不改对话档位；请求体带
   * `plugin_origin`，用户段 metadata 记来源。只有插件发送通路（features/plugin-agent-lite）会带。
   */
  pluginOrigin?: PluginOriginRef;
  /** 点插件示例卡发出的普通用户消息：只写用户段 metadata 供界面标来源，请求体不变。 */
  starterOrigin?: StarterOriginMeta;
}

/** 被 @ 的一位同事：`userUuid` 定位人，`displayName` 只用于让模型称呼和填收件人。 */
export interface MentionColleagueRef {
  userUuid: string;
  displayName: string;
}

/** 单个宿主签发的插件工作区绑定；随消息下发、由 Host 转发前复核。 */
export interface PluginBindingPayload {
  /** 旧客户端省略时按 surface 处理；activation 只能由 Rust Host 追加。 */
  kind?: "surface" | "activation";
  instance_id: string;
  plugin_id: string;
  plugin_version: string;
  workspace_id?: string;
  snapshot_version?: number;
  skill_name: string;
}
