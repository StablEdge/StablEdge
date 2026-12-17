/**
 * `conversation(action="create")` 确认卡的载荷解析。
 *
 * `kind` 与 sidecar `app/tools/conversation_constants.py::CONVERSATION_CREATE_APPROVAL_KIND` 一致；
 * 正文由 `ConversationCreateDetails` 渲染（这里只做解析，方便单测与别处复用）。
 */
export const CONVERSATION_CREATE_APPROVAL_KIND = "conversation_create";

/**
 * 指定了目标项目时 sidecar 在卡前解析好的目标（键与 `conversation_constants.py` 的
 * `APPROVAL_*` 一致）；没指定时为 null，卡片与以前一样不写目标。
 */
export interface ConversationCreateTarget {
  /** 目标项目名；全局时为空串。 */
  name: string;
  global: boolean;
  /** 发起对话所在项目名；发起对话是全局对话时为空串。 */
  sourceName: string;
  crossProject: boolean;
}

/**
 * 新对话的模型（键与 `conversation_constants.py` 的 `APPROVAL_MODEL_*` 一致）：Agent 指定的，或沿用
 * 的发起对话模型。`unverified` 为真表示模型清单暂时取不到、只按 key 原样放行。
 */
export interface ConversationCreateModel {
  key: string;
  name: string;
  unverified: boolean;
}

export interface ConversationCreateApproval {
  title: string;
  message: string;
  target: ConversationCreateTarget | null;
  model: ConversationCreateModel | null;
  /** 卡上改模型时记到哪张审批上（见 `approvalEdits`）。 */
  approvalId: string;
  /** 只有待处理的卡能改模型。 */
  pending: boolean;
}

/** 卡上可改的模型参数名；与 sidecar `CREATE_MODEL_ARG`（审批 edits 白名单）一致。 */
export const CONVERSATION_CREATE_MODEL_EDIT = "model";
/**
 * 卡上选定的思考强度（档位 id）参数名；与 sidecar `CREATE_EFFORT_EDIT` 一致。sidecar 按新对话
 * 最终用的模型重新校验，不在该模型档位菜单里就拒绝新建。
 */
export const CONVERSATION_CREATE_EFFORT_EDIT = "reasoning_effort";

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function parseTarget(toolInput: Record<string, unknown>): ConversationCreateTarget | null {
  if (typeof toolInput.target_is_global !== "boolean") return null;
  return {
    name: text(toolInput.target_workspace_name),
    global: toolInput.target_is_global,
    sourceName: text(toolInput.source_workspace_name),
    crossProject: toolInput.cross_project === true,
  };
}

function parseModel(toolInput: Record<string, unknown>): ConversationCreateModel | null {
  const key = text(toolInput.model_key).trim();
  if (!key) return null;
  return {
    key,
    name: text(toolInput.model_name).trim() || key,
    unverified: toolInput.model_unverified === true,
  };
}

export function parseConversationCreateApproval(
  kind: string | undefined,
  toolInput: Record<string, unknown>,
  approvalId = "",
  status = "pending",
): ConversationCreateApproval | null {
  if (kind !== CONVERSATION_CREATE_APPROVAL_KIND) return null;
  return {
    title: text(toolInput.title).trim(),
    message: text(toolInput.message),
    target: parseTarget(toolInput),
    model: parseModel(toolInput),
    approvalId,
    pending: status === "pending",
  };
}
