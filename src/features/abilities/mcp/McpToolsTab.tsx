import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type {
  McpRuleView,
  McpServerDetail,
  McpServerDraft,
  McpToolView,
} from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { FIELD_SELECT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { Switch } from "../../../shared/ui/Switch";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import {
  APPROVAL_MODE_ALWAYS,
  APPROVAL_MODE_WRITES,
  APPROVAL_MODES,
  MCP_AVAILABLE_STATUSES,
  MCP_ICON_SIZE,
} from "./constants";
import { TEST_ID_TOOLS_CONNECTING } from "./constantsAllow";
import { mcpApi, mcpCommandErrorText } from "./mcpApi";
import { approvalNoteOf } from "./mcpApprovalNote";
import { McpToolRow } from "./McpToolRow";

/** 规则只用来写审批状态后的说明；读不到就不写，不挡工具列表。 */
async function loadRules(): Promise<McpRuleView[]> {
  try {
    return (await mcpApi.listRules()) ?? [];
  } catch (e) {
    logger.warn("[mcp] list rules for tools tab failed:", e);
    return [];
  }
}

/**
 * 详情·工具：可用开关、审批状态、注解徽标（服务器自报）、新增 / 已变更标记与 diff；
 * 服务器级审批方式与「信任只读标注」开关（写进配置，不改启动指纹）。
 */
export function McpToolsTab({
  detail,
  catalogTick,
  onChanged,
}: {
  detail: McpServerDetail;
  catalogTick: number;
  onChanged: () => void;
}) {
  const { t } = useTranslation("skills");
  const serverId = detail.record.id;
  const [tools, setTools] = useState<McpToolView[] | null>(null);
  const [rules, setRules] = useState<McpRuleView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  // 没有快照时只自动连一次；连不上就停在错误提示，不反复拉起进程。
  const autoFetched = useRef(false);
  const canConnect = MCP_AVAILABLE_STATUSES.has(detail.summary.status);

  const load = useCallback(
    async (refresh: boolean): Promise<McpToolView[] | null> => {
      setBusy(true);
      setError(null);
      try {
        const [list, nextRules] = await Promise.all([
          mcpApi.listTools(serverId, refresh),
          loadRules(),
        ]);
        setTools(list);
        setRules(nextRules);
        return list;
      } catch (e) {
        setError(mcpCommandErrorText(t, e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [serverId, t],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const list = await load(false);
      // 刚信任的服务器还没启动过，读不到快照就显示空：这里主动连一次拉目录（用户 11-17 实机 bug）。
      if (cancelled || list?.length !== 0 || !canConnect || autoFetched.current) return;
      autoFetched.current = true;
      setConnecting(true);
      await load(true);
      // 拉到目录时宿主会广播目录变化，本 effect 已被重跑过；加载状态照样要收起。
      setConnecting(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [load, catalogTick, canConnect]);

  const act = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      await load(false);
      onChanged();
    } catch (e) {
      logger.error("[mcp] tool action failed:", e);
      setError(mcpCommandErrorText(t, e));
    }
  };

  const saveDraft = (patch: Partial<McpServerDraft>) =>
    act(() => mcpApi.upsertServer(serverId, { ...detail.record.draft, ...patch }));

  const pending = (tools ?? []).filter((tool) => tool.state === "new" || tool.state === "changed");
  const approval = detail.record.draft.approval ?? APPROVAL_MODE_ALWAYS;
  const trustReadOnly = detail.record.draft.trustReadOnlyHint === true;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2">
        <label className="flex items-center gap-2 text-caption text-fg-muted">
          {t("mcp.tools.approvalMode")}
          <select
            value={approval}
            onChange={(event) => void saveDraft({ approval: event.target.value })}
            className={`${FIELD_SELECT_CLASS} flex-none`}
          >
            {APPROVAL_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`mcp.approvalMode.${mode}`)}
              </option>
            ))}
          </select>
        </label>
        <span className="flex items-center gap-2 text-caption text-fg-muted">
          {t("mcp.tools.trustReadOnly")}
          <Switch
            size="sm"
            checked={trustReadOnly}
            onChange={(next) => void saveDraft({ trustReadOnlyHint: next })}
            ariaLabel={t("mcp.tools.trustReadOnly")}
          />
        </span>
        <span className="ml-auto flex gap-2">
          {pending.length > 0 && (
            <button
              type="button"
              onClick={() => void act(() => mcpApi.acceptToolChanges(serverId, null))}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("mcp.tools.acceptAll", { count: pending.length })}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void load(true)}
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          >
            {t("mcp.tools.refresh")}
          </button>
        </span>
      </div>
      {approval === APPROVAL_MODE_WRITES && !trustReadOnly && (
        <InlineAlert tone="info">{t("mcp.tools.writesNeedsTrust")}</InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      {connecting && (
        <p
          data-testid={TEST_ID_TOOLS_CONNECTING}
          className="flex items-center gap-2 text-caption text-fg-muted"
        >
          <Loader2 size={MCP_ICON_SIZE} className="animate-spin" />
          {t("mcp.tools.connecting", { name: detail.summary.name })}
        </p>
      )}
      {!connecting && tools && tools.length === 0 && (
        <p className="text-caption text-fg-muted">{t("mcp.tools.empty")}</p>
      )}
      <ul className="divide-y divide-line rounded-lg border border-line">
        {(tools ?? []).map((tool) => (
          <McpToolRow
            key={tool.name}
            tool={tool}
            approvalNote={approvalNoteOf(tool, rules, serverId)}
            onToggle={(next) => void act(() => mcpApi.setToolEnabled(serverId, tool.name, next))}
            onAccept={() => void act(() => mcpApi.acceptToolChanges(serverId, [tool.name]))}
          />
        ))}
      </ul>
    </div>
  );
}
