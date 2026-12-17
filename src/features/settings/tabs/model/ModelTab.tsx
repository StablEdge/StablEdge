import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_SLOTS, type AgentSlot, useModelStore } from "../../../../stores/modelStore";
import { MODEL_CATALOG_READY, isDelistedModelKey } from "../../../../stores/modelCatalog";
import {
  assignmentSaveErrorKey,
  useDelistedSlotNoticeStore,
} from "../../../model-delisting/delistedSlotNotice";
import { logger } from "../../../../platform/log";
import { AlertTriangle } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { ModelCascader } from "../../../../components/Chat/ModelSelector";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
  SettingsTabLayout,
} from "../../ui/SettingsRows";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { promptCacheTtlOptionsOf } from "../../../../stores/promptCacheTtlSupport";
import { SettingsPageLink } from "../../ui/SettingsPageLink";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { useHarnessEnabled } from "../agent/useHarnessEnabled";
import { PromptCacheTtlSection } from "./PromptCacheTtlSection";
import { FallbackChainSection } from "./FallbackChainSection";
import { BUILD_CAPS } from "../../../../platform/buildFlavor";
import { MeProvidersSection } from "../../../me-core/MeProvidersSection";
import { MeModelPageTabs } from "../../../me-core/MeModelPageTabs";

/**
 * 子代理三档未设置时的回落目标（真源在 sidecar `tools/delegate_overrides.py::_TIER_SLOTS`）：
 * 快速档回落标准档，标准档与深度档回落默认对话模型。
 */
/** 标题已经说清楚的角色不再写灰字说明（用户 12-17 Q-615）。 */
const ROLES_WITHOUT_DESC: ReadonlySet<AgentSlot> = new Set<AgentSlot>([
  "agent",
  "vision",
] as AgentSlot[]);

const SLOT_FALLBACK: Partial<Record<AgentSlot, AgentSlot>> = {
  subagent_fast: "subagent",
  subagent: "agent",
  subagent_deep: "agent",
};

/**
 * 子代理三档的说明只留一句用途（12-01）；「要支持工具调用」写在小节说明里只说一次，
 * 默认用哪些子代理、思考设置怎么沿用收进「了解更多」（`model.role.<槽>.descDetail`）。
 */
const ROLES_WITH_DETAIL: ReadonlySet<AgentSlot> = new Set<AgentSlot>([
  "subagent_fast",
  "subagent",
  "subagent_deep",
]);

/**
 * 级联选择器按模型取档位；这里只给它本槽当前模型的档位，其它模型一律显示默认档。
 * 不能传对话区的 `effortByModel`：那张表按模型共享，两个槽选同一模型时会互相覆盖。
 */
function slotEffortTable(modelKey: string | undefined, effort: string | undefined) {
  return modelKey && effort ? { [modelKey]: effort } : {};
}

export function ModelTab() {
  const { t } = useTranslation("settings");
  const models = useModelStore((s) => s.models);
  const assignments = useModelStore((s) => s.assignments);
  const slotEfforts = useModelStore((s) => s.slotEfforts);
  const loading = useModelStore((s) => s.loading);
  const loadModels = useModelStore((s) => s.loadModels);
  const loadAssignments = useModelStore((s) => s.loadAssignments);
  const updateAssignment = useModelStore((s) => s.updateAssignment);
  const assignmentsLoadError = useModelStore((s) => s.assignmentsLoadError);
  const catalogReady = useModelStore((s) => s.catalogStatus === MODEL_CATALOG_READY);
  const clearedSlots = useDelistedSlotNoticeStore((s) => s.cleared);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 「结果复核」只在复杂任务编排里被调用：编排关了就标「未生效」并标灰，但不禁用，仍可预先配好。
  const harnessOff = useHarnessEnabled() === false;
  const inactive = (role: AgentSlot) => harnessOff && role === "critic";

  // 写入失败时 store 已回滚到原设置；这里只给一句界面文案，原始错误留在日志里。
  const save = async (task: () => Promise<unknown>) => {
    setSaveError(null);
    try {
      await task();
    } catch (reason) {
      logger.warn("[model-tab] assignment save failed", reason);
      setSaveError(t(assignmentSaveErrorKey(reason, "model.roles.saveFailed")));
    }
  };
  /** 因引用的模型下架被自动改成「跟随默认」的槽：返回原 key，否则 null。 */
  const clearedDelistedKey = (role: AgentSlot): string | null => {
    const key = clearedSlots[role];
    return catalogReady && !assignments[role] && isDelistedModelKey(models, key) ? key : null;
  };

  useEffect(() => {
    loadModels();
    loadAssignments();
  }, [loadModels, loadAssignments]);

  // 任一角色指派的模型在目录里有可选时长，缓存时长才是个真选择（P-013）。
  const promptCacheTtlChoices = promptCacheTtlOptionsOf(
    AGENT_SLOTS.map((role) => models.find((model) => model.key === assignments[role])),
  );

  const roles = (
    <>
      {/* 页签名已是「角色与失败切换」，不再加小节标题和说明（用户 12-17 Q-615）。 */}
      <SettingsSection>
        {assignmentsLoadError ? (
          <InlineAlert
            tone="warning"
            role="alert"
            className="mx-4 my-2"
            icon={<AlertTriangle size={14} />}
            actions={
              <SettingsActionButton inline onClick={() => void loadAssignments()}>
                {t("model.roles.loadFailedRetry")}
              </SettingsActionButton>
            }
          >
            {t("model.roles.loadFailed")}
          </InlineAlert>
        ) : null}
        {saveError ? (
          <InlineAlert
            tone="danger"
            role="alert"
            className="mx-4 my-2"
            icon={<AlertTriangle size={14} />}
          >
            {saveError}
          </InlineAlert>
        ) : null}
        {loading ? (
          <div className="flex items-center gap-2 px-4 py-4 text-body text-fg-subtle">
            <RingSpinner size={16} />
            {t("model.roles.loading")}
          </div>
        ) : (
          AGENT_SLOTS.map((role) => (
            <div key={role} className={inactive(role) ? "opacity-60" : undefined}>
              <SettingsControlRow
                title={
                  inactive(role) ? (
                    <span className="inline-flex items-center gap-1.5">
                      {t(`model.role.${role}.title`)}
                      <span className="rounded-chat-tag bg-chat-inset px-1.5 text-caption font-normal text-fg-muted">
                        {t("model.role.critic.inactiveBadge")}
                      </span>
                    </span>
                  ) : (
                    t(`model.role.${role}.title`)
                  )
                }
                description={
                  <>
                    {inactive(role) ? (
                      <>
                        {t("model.role.critic.inactive")}{" "}
                        <SettingsPageLink page="agent.runtime">
                          {t("model.role.critic.enableLink")}
                        </SettingsPageLink>
                      </>
                    ) : ROLES_WITHOUT_DESC.has(role) ? null : (
                      t(`model.role.${role}.desc`)
                    )}
                    {ROLES_WITH_DETAIL.has(role) ? (
                      <SettingsLearnMore title={t(`model.role.${role}.title`)}>
                        {t(`model.role.${role}.descDetail`)}
                      </SettingsLearnMore>
                    ) : null}
                    {clearedDelistedKey(role) ? (
                      <span className="block text-warning">
                        {t("model.delisted.followDefault")}{" "}
                        <span className="font-mono line-through">{clearedDelistedKey(role)}</span>
                      </span>
                    ) : null}
                  </>
                }
              >
                <ModelCascader
                  models={models}
                  selectedKey={assignments[role] || ""}
                  placeholder={
                    SLOT_FALLBACK[role]
                      ? t("model.roles.fallback", {
                          role: t(`model.role.${SLOT_FALLBACK[role]}.title`),
                        })
                      : undefined
                  }
                  effortByModel={slotEffortTable(assignments[role], slotEfforts[role])}
                  placement="down"
                  triggerVariant="field"
                  onSelectModel={(key) => void save(() => updateAssignment(role, key))}
                  onSelectEffort={(key, effortId) =>
                    void save(() => updateAssignment(role, key, effortId))
                  }
                />
              </SettingsControlRow>
            </div>
          ))
        )}
      </SettingsSection>
      <FallbackChainSection />
      <PromptCacheTtlSection options={promptCacheTtlChoices} />
    </>
  );

  return (
    <SettingsTabLayout>
      {/* StablEdge Me：服务商（自己的 Key）和角色分两个页签；团队版模型来自 DAB，没有服务商这一页。 */}
      {BUILD_CAPS.LOCAL_MODEL_CORE ? (
        <MeModelPageTabs providers={<MeProvidersSection />} roles={roles} />
      ) : (
        roles
      )}
    </SettingsTabLayout>
  );
}
