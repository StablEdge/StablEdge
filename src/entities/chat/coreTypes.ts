import type { RemotePermission } from "../../generated/commands";
import type { ExtDecideSpec } from "./extDecideConfirmKind";
import type { ShareConfirmSpec } from "./shareConfirmKind";
import type { TaskActionSpec } from "./taskActionConfirmKind";
import type { TaskDispatchSpec } from "./taskDispatchConfirmKind";

/** Core thread and reference domain types. */

/**
 * 无人值守轮（对话定时）的发送字段：`unattended` 让 sidecar 走无人值守策略（禁止提问、
 * 硬例外拒绝并回执），`unattendedProfile` 是确认时选定的权限档，`scheduleRunId` 是
 * 宿主定时运行 id（发送时写进请求 `schedule_run_id`，宿主据此核对认领）。
 */
export interface UnattendedTurn {
  unattended?: boolean;
  unattendedProfile?: RemotePermission;
  scheduleRunId?: string;
}

/** 只取出无人值守字段（缺省不写键），供发送链路逐字段重组消息时展开。 */
export function unattendedTurnOf(o: UnattendedTurn): UnattendedTurn {
  if (!o.unattended) return {};
  const out: UnattendedTurn = { unattended: true };
  if (o.unattendedProfile) out.unattendedProfile = o.unattendedProfile;
  if (o.scheduleRunId) out.scheduleRunId = o.scheduleRunId;
  return out;
}

export interface Thread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Host 持久化的当前用量分段；用于重启后恢复当前段，而非回灌全生命周期。 */
  usageSegmentId?: string | null;
  /** 当前用量分段对应的 canonical 模式签名。 */
  modeSignature?: string | null;
  /** Prompt Cache 结构阶段；普通消息追加不递增，旧会话回落为 1。 */
  cacheEpoch?: number;
  /** 最近一次被删除历史前缀的摘要，用于避免同一裁剪切点重复推进 epoch。 */
  historyTrimFingerprint?: string;
  /** Sidecar 上一轮实际 system/tools/skill/model 结构摘要。 */
  structureFingerprint?: string;
  /** Sidecar 上一轮规范化 scope 快照摘要。 */
  scopeFingerprint?: string;
  /** Sidecar 上一轮裁决后的完整模型槽位配置摘要。 */
  modelConfigFingerprint?: string;
  /** 历史改写已落盘、但新 cache epoch 尚未提交的可恢复边界。 */
  cacheBoundaryPending?: PendingCacheBoundary | null;
  isPinned?: boolean;
  msgCount?: number;
  /** 绑定项目 uuid；`null`/`undefined` 表示全局对话，创建后不可改。 */
  workspaceUuid?: string | null;
  /** 由分叉创建时的来源；普通对话为空。 */
  forkedFrom?: ThreadForkOrigin | null;
  /** 归档时间（毫秒）；`null` / 缺省为未归档。项目归档不写这里，侧栏另按所属项目的 `archived_at` 收起。 */
  archivedAt?: number | null;
}

export interface ThreadForkOrigin {
  threadId: string;
  /** 父对话中最后一个被复制的 assistant 回合。 */
  anchorTurnId: string;
  forkedAt: number;
  /** 子任务转成的对话：原子任务对话 id（宿主 thread_promote 写入）；普通 fork 没有。 */
  subagentThreadId?: string;
}

export interface UserQuestionOption {
  label: string;
  description?: string;
}

/**
 * 提问输入形态：`text`（选项 + 自由文本，默认）/ `credential`（账号密码卡：前端直写
 * 密码保管箱 `owner=agent`，只把非机密确认标记回传 sidecar）/ `secret_env`、
 * `secret_env_delete`（密钥环境变量录入 / 删除确认卡：前端直写本机钥匙串，同样只回确认标记）/
 * `secret_env_token_grant`（本对话首次向命令注入 GH_TOKEN / GITLAB_TOKEN 的授权卡）/
 * `secret_env_remote_grant`（SSH 主机首次接收密钥的授权卡）。
 */
export type UserQuestionInputKind =
  | "text"
  | "credential"
  | "secret_env"
  | "secret_env_delete"
  | "secret_env_token_grant"
  | "secret_env_remote_grant"
  /** Q314「接入本对话」卡：只回确认标记，接入经宿主命令完成，下一条消息起生效。 */
  | "plugin_activation"
  /** 「转发给同事」确认卡：卡片经宿主发送，只回 share_sent / share_cancelled。 */
  | "share_confirm"
  /** 「处理同事任务」确认卡：本人点了后前端照待办页执行，只回 task_action_* 标记。 */
  | "task_action_confirm"
  /** 「派待办给同事」确认卡：本人点了后前端照新建任务选同事执行，只回 task_dispatch* 标记。 */
  | "task_dispatch_confirm";

export interface UserQuestionSpec {
  id: string;
  question: string;
  options: UserQuestionOption[];
  allowMultiple: boolean;
  inputKind?: UserQuestionInputKind;
  /** `inputKind === "credential"` 时的站点主机名。 */
  domain?: string;
  /** 密钥卡：要录入 / 删除的变量名。 */
  names?: string[];
  /** 录入卡：其中已存在、保存会覆盖的变量名。 */
  existing?: string[];
  /** 录入卡：agent 写的用途说明。 */
  description?: string;
  /** 录入卡：agent 建议的组名（Q-84，可为空）；用户可在卡片上改。 */
  group?: string;
  /** 密钥卡：发起的对话（sidecar 填写）；代码托管令牌按它对齐主机、记录授权。 */
  threadId?: string;
  /** SSH 主机授权卡：宿主给出的 SSH profile id（授权按它记录）。 */
  profileId?: string;
  /** SSH 主机授权卡：连接目标 `user@host:port`，只用于展示。 */
  host?: string;
  /** 插件接入卡：目标插件 id / 展示名（sidecar 经宿主 check 路由给出）。 */
  pluginId?: string;
  pluginName?: string;
  /** 插件接入卡：true 时主按钮是「去设置授权」（本电脑模式未授予），不接入。 */
  grantRequired?: boolean;
  /** 转发确认卡：Agent 提议的收件人、内容范围与留言（sidecar `questions[].share`）。 */
  shareConfirm?: ShareConfirmSpec;
  /** 处理同事任务确认卡：Agent 请本人确认的动作与宿主给的预览（sidecar `questions[].task_action`）。 */
  taskActionConfirm?: TaskActionSpec;
  extDecideConfirm?: ExtDecideSpec; // 处理外部审批卡（task_action.action=decide_external）
  /** 派待办确认卡：Agent 提议的同事与任务（sidecar `questions[].task_dispatch`）。 */
  taskDispatchConfirm?: TaskDispatchSpec;
}

export interface UserQuestionAnswer {
  questionId: string;
  selected: string[];
  freeText: string;
}

/**
 * 会话模式（wire 值与 sidecar `mode_policy` / `_normalize_chat_mode` 对齐）：
 * - "chat"：只读会话，工具按只读白名单过滤；
 * - "agent"：缺省，全量工具直接执行；
 * - "plan"：仅生成方案与 Todo，确认后再执行。
 */
export type ChatMode = "chat" | "agent" | "plan";

/**
 * UI 档位（切换器取值）：在 wire 三值之上增加 "complex"（Agent Complex，
 * harness 编排档）与 "task"（对话内搭建任务）。二者都**不是** wire 值——发送
 * 边界（sendActions）把 "complex" 映射为 `chat_mode: "agent"` + `harness: true`，
 * 把 "task" 映射为 `chat_mode: "agent"` + `task_builder: true`（契约见
 * docs/mode/会话模式与自动化任务边界.md §4；映射单一来源
 * `entities/chat/modeTiers.ts::toWireChatMode`）。"focus"（专注：盯着电脑上的画面
 * 按用户要求处理变化）映射 `chat_mode: "agent"` 并附带 `focus` 字段。
 */
export type UiChatMode = ChatMode | "complex" | "task" | "focus";

export type CacheBoundaryReason = "mode_switch" | "branch_resend" | "withdraw";

/** 一次尚待提交/消费的通用缓存边界。 */
export interface PendingCacheBoundary {
  /** 旧版缺省视为 mode_switch。 */
  reason?: CacheBoundaryReason;
  modeSignature?: string;
  usageSegmentId?: string;
  /** 边界建立时的旧 epoch。 */
  baseCacheEpoch: number;
  fromMode?: UiChatMode;
  toMode?: UiChatMode;
  /** 本次尝试绑定的 stream；权威事件只能消费同 stream 的 pending。 */
  requestStreamId?: string;
  /** 防止同一权威事件在持久化完成前重复触发写入。 */
  persistingEpoch?: number;
}

/** 代码引用路径语义：全局对话用绝对路径，项目对话用工作区相对路径。 */
export type CodeReferencePathMode = "absolute" | "workspace_relative";

/**
 * 编辑器选区结构化引用：用户在富编辑器里复制一段行范围，粘贴到输入框形成
 * 可回跳的引用块，并随消息以结构化形式下发给 agent 作为精确上下文。
 *
 * `path` 是给 agent 的可定位路径（按 `pathMode` 为绝对或工作区相对）；
 * `workspaceRoot` 仅前端回跳时用于还原真实绝对路径，不必下发。
 */
export interface CodeReference {
  id: string;
  path: string;
  pathMode: CodeReferencePathMode;
  workspaceRoot?: string;
  fileName: string;
  startLine: number;
  endLine: number;
  /** 选区内容快照（可能按上限截断）。 */
  text: string;
  languageId?: string;
  /** 快照是否因超过上限被截断。 */
  truncated: boolean;
}

export type OfficeReferenceKind = "docx" | "xlsx" | "pptx";

export type OfficeReferencePathMode = CodeReferencePathMode;

export type OfficeReferenceLocator =
  | {
      kind: "docx";
      startBlock: number;
      endBlock: number;
      startBlockId: string;
      endBlockId: string;
    }
  | {
      kind: "xlsx";
      sheetId: string;
      sheetName: string;
      mode: "cell" | "range" | "row" | "column";
      startRow: number;
      startCol: number;
      endRow: number;
      endCol: number;
    }
  | {
      kind: "pptx";
      slideIndex: number;
      /**
       * 只引用了这一页里的部分对象时带上：对象的形状 id（文件里 cNvPr 的 id，图片为图片 id），
       * 顺序同渲染顺序。引用整页时不带。
       */
      shapeIds?: string[];
    };

export interface OfficeReference {
  id: string;
  kind: OfficeReferenceKind;
  path: string;
  pathMode: OfficeReferencePathMode;
  workspaceRoot?: string;
  fileName: string;
  label: string;
  locator: OfficeReferenceLocator;
  text: string;
  truncated: boolean;
}

/**
 * 工作区对象引用的种类：
 * - `conversation`：左侧栏里的一条历史对话（`target` = thread id）；
 * - `web_page`：编辑工作区里的一个浏览器标签（`target` = URL）；
 * - `sub_agent`：编辑工作区里的一个子代理实况标签（`target` = worker id）。
 *
 * 文件标签不在此列——拖进输入框时直接走既有的文件附件（`<file:...>`）通道。
 */
export type ContextReferenceKind = "conversation" | "web_page" | "sub_agent";

/**
 * 用户把工作区里的某个对象（对话 / 网页 / 子代理）拖进输入框形成的结构化引用。
 * 只携带"指向"（`target`）与展示名，不携带内容快照——agent 拿到 marker 后按
 * 种类自行用 conversation / browser 等工具读取。
 */
export interface ContextReference {
  id: string;
  kind: ContextReferenceKind;
  /** 展示名：对话标题 / 网页标题 / 子代理任务摘要。 */
  title: string;
  /** 指向：thread id / URL / worker id。 */
  target: string;
  /** 仅前端展示用的图标（网页 favicon data URL），不进 marker。 */
  icon?: string | null;
}

/**
 * 输入框「/」能力引用的种类（与宿主 `CapabilityRefKind`、sidecar `CapabilityKind` 同值）：
 * 插件（`target` = plugin_id）、MCP 服务（服务器名）、MCP 工具（`mcp__<server>__<tool>`）、CLI（登记名）。
 */
export type CapabilityKind = "plugin" | "mcp_server" | "mcp_tool" | "cli";

/** 能力引用的身份：随请求下发的 `explicit_capabilities` 条目、用户段 metadata 里记下的条目。 */
export interface CapabilityRefKey {
  kind: CapabilityKind;
  target: string;
}

/** 输入框 chip / 消息 marker 承载的能力引用：身份 + 展示名。 */
export interface CapabilityRef extends CapabilityRefKey {
  title: string;
}

/** 输入框「/」召唤的功力包：chip / marker 上的身份 + 展示名；成员在发送时按最新清单展开。 */
export interface PowerPackRef {
  id: string;
  name: string;
}

/** 发送选项里与能力引用相关的字段（`SendMessageOptions` 继承它）。 */
export interface CapabilityRefOptions {
  /** 只来自输入框里的结构化 chip；手打 / 粘贴的 marker 不算。 */
  explicitCapabilities?: CapabilityRefKey[];
  /** 同上，只来自包 chip；只对这一条消息生效。 */
  explicitPacks?: PowerPackRef[];
}
