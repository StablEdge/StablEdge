/**
 * 插件发起 Agent Lite 的前端内部类型（camelCase）。bridge 线负责与契约的 snake_case 互相映射：
 * `thread.project_id` → `projectId`、返回 `{run_id, thread_id, queued}` ← {@link PluginAgentLiteSendResult}。
 */
import type { CapabilityRefKey } from "../../entities/chat/coreTypes";
import type { ImageAttachment } from "../../entities/chat/historyTypes";
import type { PluginOriginSurface } from "../../entities/chat/pluginOrigin";
import type { PluginBindingPayload } from "../../entities/chat/sendTypes";
import type {
  PLUGIN_AGENT_LITE_ERROR_KIND,
  PLUGIN_AGENT_LITE_RUN_PHASE,
  PLUGIN_AGENT_LITE_THREAD_KIND,
  PLUGIN_AGENT_LITE_TOOL_STATUS,
  PLUGIN_AGENT_LITE_WAITING_REASON,
} from "./constants";

type ValueOf<T> = T[keyof T];
type Phase = typeof PLUGIN_AGENT_LITE_RUN_PHASE;
type ThreadKind = typeof PLUGIN_AGENT_LITE_THREAD_KIND;

export type PluginAgentLiteErrorKind = ValueOf<typeof PLUGIN_AGENT_LITE_ERROR_KIND>;
export type PluginAgentLiteRunPhase = ValueOf<typeof PLUGIN_AGENT_LITE_RUN_PHASE>;
export type PluginAgentLiteToolStatus = ValueOf<typeof PLUGIN_AGENT_LITE_TOOL_STATUS>;
export type PluginAgentLiteWaitingReason = ValueOf<typeof PLUGIN_AGENT_LITE_WAITING_REASON>;

/** 发起方：哪个插件、哪个界面实例、什么界面。宿主会按 `instanceId` 复核并覆盖另两项。 */
export interface PluginAgentLiteOrigin {
  pluginId: string;
  instanceId: string;
  surfaceKind: PluginOriginSurface;
}

/** `thread` 参数（契约 §3.1）；省略等于 `{ kind: "current" }`。 */
export type PluginAgentLiteThreadTarget =
  | { kind: ThreadKind["NEW"]; projectId?: string | null; title?: string }
  | { kind: ThreadKind["CURRENT"] }
  | { kind: ThreadKind["ID"]; threadId: string };

export interface PluginAgentLiteSummon {
  skills?: string[];
  capabilities?: CapabilityRefKey[];
}

export interface PluginAgentLiteSendRequest {
  origin: PluginAgentLiteOrigin;
  message: string;
  thread?: PluginAgentLiteThreadTarget;
  /** 只管这一轮；省略时用目标对话自己的模型。 */
  modelKey?: string;
  summon?: PluginAgentLiteSummon;
  /**
   * `thread.kind="current"` 的锚点，由 bridge 线按界面给出：侧栏面板传面板锚定的对话
   * （锚在草稿上传 null = 新建）；整页 / 窗口省略 = 主窗口当前活动对话。
   */
  anchorThreadId?: string | null;
  /** 目标对话定下来之后取本轮附件（截图转存要用 thread id）；由 bridge 线提供。 */
  resolveAttachments?: (threadId: string) => Promise<ImageAttachment[] | undefined>;
  /** 宿主签发的插件绑定，原样随消息下发。 */
  pluginBindings?: PluginBindingPayload[];
  /**
   * 目标对话已落实（模型校验之后、取附件之前）时同步调用；`created` 表示这一轮新建了对话。
   * bridge 线在这里处理面板锚在草稿上的情形（契约第 10 节第 17 条）。
   */
  onThreadReady?: (threadId: string, created: boolean) => void;
}

export interface PluginAgentLiteSendResult {
  runId: string;
  threadId: string;
  /** true：目标对话正在跑，这条已排队，之后的结果走事件。 */
  queued: boolean;
}

/** 失败 / 被拒事件与错误共用的细节。 */
export interface PluginAgentLiteErrorDetails {
  /** 前端判出的原因（`PLUGIN_AGENT_LITE_REJECT_REASON`）或发送链路的拒绝原因。 */
  reason?: string;
  /** 宿主命令报错时的宿主错误码，原样透传。 */
  hostErrorCode?: string;
  /** 参数校验失败的字段路径（如 `summon.skills[3]`）。 */
  field?: string;
}

interface RunEventBase {
  runId: string;
  threadId: string;
}

/** `agent.lite.run` 事件（契约 §4.1，camelCase）；bridge 线转成 snake_case 再推给插件。 */
export type PluginAgentLiteRunEvent = RunEventBase &
  (
    | { phase: Phase["QUEUED"] | Phase["STARTED"] | Phase["STOPPED"] }
    | { phase: Phase["DELTA"]; text: string }
    | { phase: Phase["TOOL"]; toolName: string; status: PluginAgentLiteToolStatus }
    | { phase: Phase["WAITING"]; reason: PluginAgentLiteWaitingReason }
    | { phase: Phase["COMPLETED"]; text: string; usage?: { totalTokens: number } }
    | {
        phase: Phase["FAILED"] | Phase["REJECTED"];
        kind: PluginAgentLiteErrorKind;
        message: string;
        details: PluginAgentLiteErrorDetails;
      }
  );

/** 事件出口：bridge 线安装；只发给发起这一轮的界面实例，实例已关由它丢弃。 */
export type PluginAgentLiteEventSink = (instanceId: string, event: PluginAgentLiteRunEvent) => void;
