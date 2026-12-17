/**
 * 输入框上方的插件绑定芯片：展示本条消息会把哪些插件工作区签给 Agent。
 *
 * 只列锚定在本对话的插件块（别的对话打开的不会溢出到这里）。
 * 多工作区兼容的用户可控面：本对话打开且支持 Agent 集成的插件块默认全部绑定
 * （聚焦的是 primary），点击芯片可单独解绑 / 恢复，避免"开着插件面板就永远
 * 被一个插件占满对话"。解绑只影响发送时携带的绑定，不关闭工作区本身。
 */
import { Blocks, Star } from "../../shared/ui/icons";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { agentBindableEntries } from "./agentBindings";
import { usePluginActivationStore } from "./pluginActivationStore";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";
import { workspaceTitle } from "./pluginWorkspaceLabels";
import { PluginActivationChips } from "./PluginActivationChips";
import { useActivationThreadKey, usePluginActivationItems } from "./usePluginActivation";

export function PluginBindingChips({ threadId }: { threadId?: string | null }) {
  const { t, i18n } = useTranslation("chat");
  // 选原始切片再 useMemo 组装：选择器直接返回新数组会让 zustand 每次都判定
  // 状态变化，触发无限重渲染。
  const sessions = usePluginWorkspaceStore((s) => s.sessions);
  const focusedLeafId = usePluginWorkspaceStore((s) => s.focusedLeafId);
  const bindingDisabled = usePluginWorkspaceStore((s) => s.bindingDisabled);
  const toggleAgentBinding = usePluginWorkspaceStore((s) => s.toggleAgentBinding);
  const anchors = usePluginActivationStore((s) => s.surfaceAnchors);
  const threadKey = useActivationThreadKey(threadId);
  const entries = useMemo(
    () => agentBindableEntries({ sessions, focusedLeafId, bindingDisabled, anchors }, threadKey),
    [sessions, focusedLeafId, bindingDisabled, anchors, threadKey],
  );
  // 常驻插件每轮自动接入、在插件下拉与顶栏常驻指示里可见，这里只放按需接入的。
  const activationItems = usePluginActivationItems(threadKey).filter(
    (item) => item.active && item.mode !== "resident",
  );
  if (entries.length === 0 && activationItems.length === 0) return null;

  const locale = i18n.language;
  const boundCount = entries.filter((item) => !item.disabled).length;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      <PluginActivationChips items={activationItems} threadKey={threadKey} />
      {entries.map(({ leafId, entry, disabled }, index) => {
        const title = workspaceTitle(entry.definition, locale, entry.titleOverride);
        const isPrimary = index === 0 && !disabled;
        return (
          <button
            key={leafId}
            type="button"
            onClick={() => toggleAgentBinding(leafId)}
            title={
              disabled
                ? t("composer.pluginBinding.rebindHint", { name: title })
                : t("composer.pluginBinding.unbindHint", { name: title })
            }
            aria-pressed={!disabled}
            className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption transition-colors ${
              disabled
                ? "border-dashed border-border text-fg-subtle hover:text-fg-muted hover:border-fg-subtle"
                : "border-plugin-chip-border bg-plugin-chip-bg text-plugin-chip-fg hover:bg-plugin-chip-hover"
            }`}
          >
            <Blocks size={11} className="shrink-0" />
            <span className="max-w-40 truncate">{title}</span>
            {isPrimary && boundCount > 1 && (
              <Star
                size={10}
                className="shrink-0"
                aria-label={t("composer.pluginBinding.primary")}
              />
            )}
          </button>
        );
      })}
      {entries.length > 0 && boundCount === 0 && (
        <span className="text-caption text-fg-subtle">{t("composer.pluginBinding.noneBound")}</span>
      )}
    </div>
  );
}
