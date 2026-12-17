import { Check, ChevronDown, X } from "../../shared/ui/icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";
import { PluginIcon } from "../knowledge-plugins/PluginIcon";
import { openPluginEntry } from "../plugin-window/pluginEntryLaunch";
import { useOpenPluginWindows } from "../plugin-window/useOpenPluginWindows";
import { PluginActivationSection } from "./PluginActivationSection";
import { openLaunchWindows } from "./openLaunchWindows";
import { OpenLaunchWindowRow } from "./PluginSwitcherWindowRows";
import { pluginLabel, workspaceTitle } from "./pluginWorkspaceLabels";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";
import { useActivationThreadKey, usePluginActivationItems } from "./usePluginActivation";

export function PluginWorkspaceSwitcher({
  onActivateChat,
}: {
  onActivateChat?: () => void;
} = {}) {
  const { t, i18n } = useTranslation("workspace");
  const locale = i18n.language;
  const [open, setOpen] = useState(false);
  const available = usePluginWorkspaceStore((state) => state.available);
  const sessions = usePluginWorkspaceStore((state) => state.sessions);
  const focusedLeafId = usePluginWorkspaceStore((state) => state.focusedLeafId);
  const refresh = usePluginWorkspaceStore((state) => state.refresh);
  const closeWorkspace = usePluginWorkspaceStore((state) => state.close);
  const focus = usePluginWorkspaceStore((state) => state.focus);
  const threadKey = useActivationThreadKey();
  const activationItems = usePluginActivationItems(threadKey);
  const openEntries = Object.entries(sessions);
  const openLeafIds = new Set(Object.keys(sessions));
  // launch=window 的插件没有面板：「已打开」里显示它的窗口（点击聚焦、✕ 关窗）。
  const openWindows = openLaunchWindows(available, useOpenPluginWindows());
  const openWindowLeafIds = new Set(openWindows.map((row) => row.leafId));
  // 已在「已打开」里的（面板或窗口）不再出现在「可用插件」里。
  const closedAvailable = available.filter((definition) => {
    const leafId = pluginLeafId(definition.pluginId, definition.workspace.id);
    return !openLeafIds.has(leafId) && !openWindowLeafIds.has(leafId);
  });
  const openCount = openEntries.length + openWindows.length;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  return (
    <div>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        offset={4}
        role="menu"
        className="z-[220] w-80 rounded-lg border border-line bg-surface-overlay p-2 shadow-xl"
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            data-window-control="true"
            type="button"
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-body font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            aria-expanded={open}
            title={t("pluginWorkspace.switcher")}
          >
            <span className="max-w-32 truncate">
              {openCount === 1 && openEntries.length === 1
                ? workspaceTitle(
                    openEntries[0][1].definition,
                    locale,
                    openEntries[0][1].titleOverride,
                  )
                : openCount === 1 && openWindows.length === 1
                  ? workspaceTitle(openWindows[0].definition, locale)
                  : t("pluginWorkspace.button")}
            </span>
            {openCount > 1 && <span className="tabular-nums">{openCount}</span>}
            <ChevronDown size={14} />
          </button>
        )}
      >
        {openCount > 0 && (
          <section className="space-y-1 border-b border-line pb-2">
            <p className="px-2 py-1 text-caption font-medium text-fg">
              {t("pluginWorkspace.open")}
            </p>
            {openEntries.map(([leafId, entry]) => (
              <div
                key={leafId}
                className="flex items-center gap-1 rounded-md hover:bg-surface-hover"
              >
                <button
                  type="button"
                  onClick={() => {
                    onActivateChat?.();
                    focus(leafId);
                    setOpen(false);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                >
                  <PluginIcon
                    pluginId={entry.definition.pluginId}
                    hasIcon={entry.definition.hasIcon}
                    sizePx={28}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body text-fg">
                      {workspaceTitle(entry.definition, locale, entry.titleOverride)}
                    </span>
                    <span className="block truncate text-micro text-fg-muted">
                      {pluginLabel(entry.definition, locale)}
                    </span>
                  </span>
                  {focusedLeafId === leafId ? (
                    <Check size={14} className="shrink-0 text-fg-muted" />
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => void closeWorkspace(leafId)}
                  className="mr-1 rounded p-1 text-fg-muted hover:bg-surface-active hover:text-fg"
                  aria-label={t("pluginWorkspace.close")}
                >
                  <X size={15} />
                </button>
              </div>
            ))}
            {openWindows.map((row) => (
              <OpenLaunchWindowRow key={row.window.window_handle} row={row} locale={locale} />
            ))}
          </section>
        )}
        <section className={openCount > 0 ? "pt-2" : undefined}>
          <p className="px-2 py-1 text-caption font-medium text-fg">
            {t("pluginWorkspace.available")}
          </p>
          {available.length === 0 && activationItems.length === 0 ? (
            <p className="px-2 py-4 text-center text-caption text-fg-muted">
              {t("pluginWorkspace.empty")}
            </p>
          ) : (
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {closedAvailable.map((definition) => {
                const leafId = pluginLeafId(definition.pluginId, definition.workspace.id);
                return (
                  <button
                    key={leafId}
                    type="button"
                    data-plugin-available={leafId}
                    onClick={() => {
                      setOpen(false);
                      // launch=window → 开窗（不切回对话页）；否则切回对话页并打开面板。
                      void openPluginEntry({ definition, threadKey, beforePanel: onActivateChat });
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-surface-hover"
                  >
                    <PluginIcon
                      pluginId={definition.pluginId}
                      hasIcon={definition.hasIcon}
                      sizePx={28}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body text-fg">
                        {workspaceTitle(definition, locale)}
                      </span>
                      <span className="block truncate text-micro text-fg-muted">
                        {pluginLabel(definition, locale)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <PluginActivationSection items={activationItems} threadKey={threadKey} />
        </section>
      </DropdownShell>
    </div>
  );
}
