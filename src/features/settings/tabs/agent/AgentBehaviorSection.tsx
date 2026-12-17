import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SettingsNumberRow, SettingsSection, SettingsToggleRow } from "../../ui/SettingsRows";
import {
  AGENT_GENERAL_DEFAULTS,
  APPROVAL_TIMEOUT_SECONDS_MAX,
  APPROVAL_TIMEOUT_SECONDS_MIN,
  MAX_ITERATIONS_MAX,
  MAX_ITERATIONS_MIN,
  SUBAGENT_CONCURRENCY_MAX,
  SUBAGENT_CONCURRENCY_MIN,
  fetchAgentGeneralSettings,
  patchAgentGeneralSettings,
  type AgentGeneralSettings,
} from "./generalSettings";
import { CardTimeoutTransfer } from "./CardTimeoutTransfer";
import { useCardTimeoutStore } from "../../../../stores/cardTimeoutStore";
import { setGlobalSafety } from "../../../../api/threadSafety";
import { enabledOf, useThreadSafetyStore } from "../../../../stores/threadSafetyStore";
import type { CardTimeoutCategory } from "../../../../entities/chat/cardTimeouts";
import { SETTINGS_SECTION, useSettingsChanged } from "../../useSettingsChanged";

/** 通用设置里本节会显示的两组：终端改了其中任一组就重读。 */
const BEHAVIOR_SECTIONS = [SETTINGS_SECTION.RUNTIME, SETTINGS_SECTION.SAFETY] as const;

/**
 * Agent 运行行为：安全确认门禁、Complex 档总开关、Lite Todo 指南、迭代熔断。
 *
 * 各项同属 sidecar 的 general settings，共用一次读取与部分更新的 PUT，所以放在
 * 同一个 section 里而不是各自拉一遍接口。
 */
/** sidecar 未收到宿主 scope 推送时的错误标记（`settings_routes.update_general`）。 */
const SCOPE_NOT_PUSHED = "SCOPE_NOT_PUSHED";

/**
 * 设置页按二级页拆开渲染时只取其中一半：`safety` 是执行前确认和确认卡等待时长
 * （秒数与逐类一直等同在一行，连同失败提示和关闭执行前确认时才出的警告），`runtime` 是编排、Todo、迭代上限与子代理
 * 并发。不传时整节照旧。
 *
 * 卡片等待时限放在 `safety`：逐类「一直等」与等待秒数是同一件事的两半，分在两页时用户
 * 找不到不限时开关（用户 11-17：「原来的设置里可以设置不限时的穿梭机消失了？！」）。
 */
export type AgentBehaviorPart = "safety" | "runtime";

export function AgentBehaviorSection({
  onError,
  part,
  safetyRows,
}: {
  onError: (message: string) => void;
  part?: AgentBehaviorPart;
  /** 接在「确认卡等待时长」后、同一张列表里的行（安全页的文件范围与终端日志）。 */
  safetyRows?: ReactNode;
}) {
  const showSafety = part !== "runtime";
  const showRuntime = part !== "safety";
  const { t } = useTranslation("settings");
  const [settings, setSettings] = useState<AgentGeneralSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // 不限时类别以 store 为准：卡片底部的开关也会改它，设置页开着时要即时跟上。
  const untimed = useCardTimeoutStore((s) => s.untimed);
  const syncUntimed = useCardTimeoutStore((s) => s.syncFromSnapshot);
  const setUntimed = useCardTimeoutStore((s) => s.setUntimed);
  // 全局默认安全档：值只读宿主镜像，写只调 `thread_safety_global_set`（手机安全档契约 §7.11）。
  const safetyOn = useThreadSafetyStore((s) => enabledOf(s.globalLevel));
  const safetyLoaded = useThreadSafetyStore((s) => s.loaded);
  const [safetySaving, setSafetySaving] = useState(false);
  // 别处（终端 `/settings`）改了这两组就加一，触发下面的 effect 重读。
  const [revision, setRevision] = useState(0);
  useSettingsChanged(BEHAVIOR_SECTIONS, () => setRevision((n) => n + 1));

  useEffect(() => {
    let cancelled = false;
    void fetchAgentGeneralSettings()
      .then((snapshot) => {
        if (cancelled) return;
        setSettings(snapshot);
        syncUntimed(snapshot.untimed_card_categories);
      })
      .catch(() => {
        // 读失败按宿主默认值渲染，保证开关不会以"关闭"的假象呈现。
        if (!cancelled) setSettings(AGENT_GENERAL_DEFAULTS);
      });
    void useThreadSafetyStore.getState().ensureLoaded();
    return () => {
      cancelled = true;
    };
  }, [syncUntimed, revision]);

  const reportFailure = (e: unknown) => {
    // 写失败时开关不会动，光靠页底的状态行不够——页面一长它就在可视区外，
    // 用户只会看到"开关点了没反应"。所以就地说明原因。
    const detail = String(e);
    const message = detail.includes(SCOPE_NOT_PUSHED)
      ? t("agent.behavior.scopeNotReady")
      : t("agent.behavior.saveFailed", { error: detail });
    setFailure(message);
    onError(message);
  };

  const persistGlobalSafety = async (next: boolean) => {
    setSafetySaving(true);
    setFailure(null);
    try {
      await setGlobalSafety(next);
    } catch (e) {
      reportFailure(e);
    } finally {
      setSafetySaving(false);
    }
  };

  const persist = async (
    patch: Partial<Omit<AgentGeneralSettings, "agent_safety_confirmation_enabled">>,
  ) => {
    setSaving(true);
    setFailure(null);
    try {
      const snapshot = await patchAgentGeneralSettings(patch);
      setSettings(snapshot);
      syncUntimed(snapshot.untimed_card_categories);
    } catch (e) {
      reportFailure(e);
    } finally {
      setSaving(false);
    }
  };

  const persistUntimed = async (next: CardTimeoutCategory[]) => {
    setSaving(true);
    setFailure(null);
    try {
      await setUntimed(next);
    } catch (e) {
      reportFailure(e);
    } finally {
      setSaving(false);
    }
  };

  const current = settings ?? AGENT_GENERAL_DEFAULTS;
  const disabled = saving || !settings;
  // 拆页后只有整节（不传 part）挂「运行行为」：安全页、运行方式页的页头已是页名，
  // 再挂「执行确认」这类小节标题就和首行同义（12-01 设置页约定）。
  const sectionTitle = part ? undefined : t("agent.behavior.title");

  return (
    <>
      <SettingsSection title={sectionTitle}>
        {showSafety && (
          <SettingsToggleRow
            title={t("agent.safety.title")}
            description={t("agent.safety.desc")}
            checked={safetyOn}
            disabled={safetySaving || !safetyLoaded}
            onChange={(next) => void persistGlobalSafety(next)}
          />
        )}
        {showSafety && (
          // 12-01：等待秒数和逐类「一直等」合成一行「确认卡等待时长」；存储仍是同一个
          // approval_timeout_seconds 加 untimed 列表，不涉及配置迁移。
          <CardTimeoutTransfer
            untimed={untimed}
            timeoutSeconds={current.approval_timeout_seconds}
            min={APPROVAL_TIMEOUT_SECONDS_MIN}
            max={APPROVAL_TIMEOUT_SECONDS_MAX}
            disabled={disabled}
            onChange={(next) => void persistUntimed(next)}
            onTimeoutCommit={(next) => void persist({ approval_timeout_seconds: next })}
          />
        )}
        {showSafety && safetyRows}
        {showRuntime && (
          <>
            <SettingsToggleRow
              title={t("agent.harness.title")}
              description={t("agent.harness.desc")}
              checked={current.harness_enabled}
              disabled={disabled}
              onChange={(next) => void persist({ harness_enabled: next })}
            />
            <SettingsToggleRow
              title={t("agent.granularTodos.title")}
              description={t("agent.granularTodos.desc")}
              checked={current.lite_granular_todos_enabled}
              disabled={disabled}
              onChange={(next) => void persist({ lite_granular_todos_enabled: next })}
            />
            <SettingsNumberRow
              title={t("agent.maxIterations.title")}
              description={t("agent.maxIterations.desc")}
              value={current.max_iterations}
              min={MAX_ITERATIONS_MIN}
              max={MAX_ITERATIONS_MAX}
              disabled={disabled}
              onCommit={(next) => void persist({ max_iterations: next })}
            />
            <SettingsNumberRow
              title={t("agent.subagentConcurrency.title")}
              description={t("agent.subagentConcurrency.desc")}
              value={current.subagent_max_concurrency}
              min={SUBAGENT_CONCURRENCY_MIN}
              max={SUBAGENT_CONCURRENCY_MAX}
              disabled={disabled}
              onCommit={(next) => void persist({ subagent_max_concurrency: next })}
            />
          </>
        )}
      </SettingsSection>
      {failure && (
        <div
          role="alert"
          className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger transition-colors duration-300"
        >
          {failure}
        </div>
      )}
      {showSafety && safetyLoaded && !safetyOn && (
        <div className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning transition-colors duration-300">
          {t("agent.safety.warning")}
        </div>
      )}
    </>
  );
}
