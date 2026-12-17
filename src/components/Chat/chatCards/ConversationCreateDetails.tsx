/**
 * `conversation(action="create")` 确认卡的正文：要转交的任务原文。
 * 对话标题已是卡头摘要（12-01 摘要取结构化字段），正文不再重复「标题：…」一行。
 *
 * 用户在这一张卡上决定「是否让 Agent 另起一条对话去做这件事」，所以任务正文必须完整可读——
 * 通用参数预览会把它截到 200 字，审批时看不见全貌。正文限高可滚，长任务不会把卡片撑爆。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { setApprovalEdit } from "../../../features/chat/approval-edits/approvalEdits";
import { CHAT_INSET_CLASS } from "../../../features/chat/surface/chatSurfaceStyles";
import { resolveModelEffort, useModelStore } from "../../../stores/modelStore";
import { threadEffortOverlay } from "../../../stores/threadEffort";
import { ModelCascader } from "../ModelCascader";
import {
  CONVERSATION_CREATE_EFFORT_EDIT,
  CONVERSATION_CREATE_MODEL_EDIT,
  type ConversationCreateApproval,
  type ConversationCreateModel,
  type ConversationCreateTarget,
} from "./conversationCreateApproval";

/**
 * 指定了目标项目时写出「建到哪」：项目名或「全局」加粗；和来源项目不同时整行用警示色，
 * 并写出来源项目——用户要一眼看出这条对话不会出现在当前项目里。
 */
function TargetLine({ target }: { target: ConversationCreateTarget }) {
  const { t } = useTranslation("chat");
  const name = target.global ? t("permission.conversationCreate.global") : target.name;
  const source = target.sourceName || t("permission.conversationCreate.global");
  return (
    <div
      data-testid="conversation-create-target"
      className={target.crossProject ? "text-warning" : "text-fg-secondary"}
    >
      {t("permission.conversationCreate.targetLabel")}:{" "}
      <span className="font-semibold">{name}</span>
      {target.crossProject && (
        <span> ({t("permission.conversationCreate.crossProject", { source })})</span>
      )}
    </div>
  );
}

/**
 * 新对话的模型与思考强度：默认是 Agent 指定的（或沿用的）模型，待处理时可用与聊天框同一个选择器改。
 * 只有改成别的模型才记为模型 edits；改回默认值就撤销。
 *
 * 强度没选过时按 `resolveModelEffort`（用户按模型的记忆 → 服务端默认档）给出，换模型就回到新模型的
 * 这一档。卡上显示的强度就是新对话要用的强度，所以只要有档位就记为强度 edits，一并带回 sidecar
 * 重新校验；卡上的选择只属于新对话，不写全局 `effortByModel`。
 */
function ModelLine({
  model,
  approvalId,
  pending,
}: {
  model: ConversationCreateModel;
  approvalId: string;
  pending: boolean;
}) {
  const { t } = useTranslation("chat");
  const models = useModelStore((s) => s.models);
  const effortByModel = useModelStore((s) => s.effortByModel);
  const [selected, setSelected] = useState(model.key);
  /** 用户在卡上点过的强度；换模型时清空，回到新模型的默认 / 记忆档。 */
  const [picked, setPicked] = useState<string | null>(null);
  const effort = picked ?? resolveModelEffort(models, selected, effortByModel);
  const choose = useCallback(
    (key: string) => {
      setSelected(key);
      setPicked(null);
      setApprovalEdit(approvalId, CONVERSATION_CREATE_MODEL_EDIT, key === model.key ? null : key);
    },
    [approvalId, model.key],
  );
  const chooseEffort = useCallback(
    (key: string, effortId: string) => {
      setSelected(key);
      setPicked(effortId);
      setApprovalEdit(approvalId, CONVERSATION_CREATE_MODEL_EDIT, key === model.key ? null : key);
    },
    [approvalId, model.key],
  );
  useEffect(() => {
    if (pending) setApprovalEdit(approvalId, CONVERSATION_CREATE_EFFORT_EDIT, effort);
  }, [approvalId, effort, pending]);
  // 选择器只认按模型的记忆：叠上卡上的选择用于展示，不写回 store。
  const shownEfforts = useMemo(
    () => threadEffortOverlay(effortByModel, selected, effort ?? undefined),
    [effort, effortByModel, selected],
  );
  const listed = models.some((item) => item.key === selected);
  return (
    <>
      <div data-testid="conversation-create-model" className="flex items-center gap-1">
        {t("permission.conversationCreate.modelLabel")}:
        {!listed && <span className="font-semibold text-fg-secondary">{model.name}</span>}
        {models.length > 0 && (
          <ModelCascader
            models={models}
            selectedKey={selected}
            effortByModel={shownEfforts}
            onSelectModel={choose}
            onSelectEffort={chooseEffort}
            compact
            placement="down"
            disabled={!pending}
          />
        )}
      </div>
      {model.unverified && selected === model.key && (
        <div className="text-fg-muted">{t("permission.conversationCreate.modelUnverified")}</div>
      )}
    </>
  );
}

export function ConversationCreateDetails({ payload }: { payload: ConversationCreateApproval }) {
  const { t } = useTranslation("chat");
  return (
    <div className="grid gap-1 px-4 py-2 text-caption text-fg-subtle">
      {payload.target && <TargetLine target={payload.target} />}
      {payload.model && (
        <ModelLine
          model={payload.model}
          approvalId={payload.approvalId}
          pending={payload.pending}
        />
      )}
      <div>{t("permission.conversationCreate.messageLabel")}</div>
      <pre
        className={`${CHAT_INSET_CLASS} max-h-48 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-caption text-fg-secondary`}
      >
        {payload.message}
      </pre>
    </div>
  );
}
