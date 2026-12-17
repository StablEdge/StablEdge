import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListChecks, Plug, Plus, ShieldAlert } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import {
  ABILITY_CATALOG_GRID_CLASS,
  AbilityCatalogLoading,
} from "../../skills/AbilityCatalogPrimitives";
import {
  MCP_EMPTY_ICON_SIZE,
  MCP_ICON_SIZE,
  PREF_KEY_MCP_SAFETY_SEEN,
  PREF_VALUE_SEEN,
} from "./constants";
import { McpAddDialog } from "./McpAddDialog";
import { useMcpFocusRequestStore } from "./mcpFocusRequestStore";
import { McpRulesDialog } from "./McpRulesDialog";
import { McpServerCard } from "./McpServerCard";
import { McpServerDialogs } from "./McpServerDialogs";
import { groupServers } from "./mcpView";
import { useMcpCardActions } from "./useMcpCardActions";
import { useMcpServers } from "./useMcpServers";
import { useMcpWarmUp } from "./useMcpWarmUp";

/**
 * 能力中心 › MCP：首次进入的安全提示、按作用域分组的服务器卡片网格、添加 / 规则入口，
 * 以及详情、启用确认卡等弹窗。列表随宿主事件刷新。
 */
export function McpSection() {
  const { t } = useTranslation("skills");
  const { servers, loaded, error, reload, catalogTick } = useMcpServers();
  const safetySeen = useUiPreferences(
    (s) => s.values[PREF_KEY_MCP_SAFETY_SEEN] === PREF_VALUE_SEEN,
  );
  const [adding, setAdding] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const { warmingIds, warmUp } = useMcpWarmUp(servers);
  const actions = useMcpCardActions(reload, warmUp);
  const { busyId, actionError, openDetail } = actions;

  const focusRequest = useMcpFocusRequestStore((s) => s.request);
  const clearFocus = useMcpFocusRequestStore((s) => s.clearRequest);
  useEffect(() => {
    if (!focusRequest || !loaded) return;
    const target = servers.find((server) => server.name === focusRequest.serverName);
    if (target) openDetail(target.id);
    clearFocus();
  }, [clearFocus, focusRequest, loaded, openDetail, servers]);

  const groups = groupServers(servers);
  return (
    <div className="space-y-4" data-testid="mcp-section">
      {!safetySeen && (
        <InlineAlert
          tone="warning"
          icon={<ShieldAlert size={MCP_ICON_SIZE} />}
          actions={
            <button
              type="button"
              onClick={() =>
                useUiPreferences.getState().set(PREF_KEY_MCP_SAFETY_SEEN, PREF_VALUE_SEEN)
              }
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("mcp.safety.ack")}
            </button>
          }
        >
          <p className="font-medium">{t("mcp.safety.title")}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            <li>{t("mcp.safety.trustedOnly")}</li>
            <li>{t("mcp.safety.injection")}</li>
            <li>{t("mcp.safety.noAudit")}</li>
          </ul>
        </InlineAlert>
      )}
      <div className="flex items-center gap-2">
        <h3 className="text-subtitle font-semibold text-fg">{t("mcp.title")}</h3>
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={() => setShowRules(true)}
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          >
            <ListChecks size={MCP_ICON_SIZE} />
            {t("mcp.rules.open")}
          </button>
          <button
            type="button"
            onClick={() => setAdding(true)}
            className={PAGE_PRIMARY_BUTTON_CLASS}
          >
            <Plus size={MCP_ICON_SIZE} />
            {t("mcp.add.open")}
          </button>
        </span>
      </div>
      {(error || actionError) && (
        <InlineAlert tone="danger" role="alert">
          {actionError ?? error}
        </InlineAlert>
      )}
      {!loaded ? (
        <AbilityCatalogLoading />
      ) : servers.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl bg-surface-elevated px-6 py-16 text-center text-fg-subtle shadow-sm">
          <Plug size={MCP_EMPTY_ICON_SIZE} strokeWidth={1.5} />
          <p className="mt-3 text-body text-fg-secondary">{t("mcp.empty.title")}</p>
          <p className="mt-1 max-w-xl text-caption">{t("mcp.empty.hint")}</p>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.scope} className="space-y-2">
            <h4 className="text-caption font-medium text-fg-muted">
              {t(`mcp.scope.${group.scope}`)}
            </h4>
            <div className={ABILITY_CATALOG_GRID_CLASS}>
              {group.servers.map((server) => (
                <McpServerCard
                  key={server.id}
                  server={server}
                  busy={busyId === server.id}
                  warming={warmingIds.has(server.id)}
                  onOpen={() => openDetail(server.id)}
                  onToggle={(next) => void actions.toggle(server.id, next)}
                  onMenu={(action) => actions.runMenu(server, action)}
                />
              ))}
            </div>
          </section>
        ))
      )}
      {adding && (
        <McpAddDialog
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            void reload();
          }}
        />
      )}
      {showRules && <McpRulesDialog onClose={() => setShowRules(false)} />}
      <McpServerDialogs
        actions={actions}
        catalogTick={catalogTick}
        reload={reload}
        warmUp={warmUp}
      />
    </div>
  );
}
