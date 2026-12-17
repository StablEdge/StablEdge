/**
 * 一个平台工具（目录条目）一张卡（S01 / S05 / S06）：工具行 + 状态提示 + 来源子行。
 * 工具开关对应已登记 CLI 的启用状态（Q2-A，`cli_set_enabled`）；没登记（没装）时不给开关。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Download,
  LogIn,
  Plug,
  RefreshCw,
  SquareTerminal,
} from "../../../../shared/ui/icons";
import type {
  CliAuthStatus,
  CliCatalogView,
  CliToolEntry,
  ExtSourceStatus,
} from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { StatusTag } from "../../../../shared/ui/StatusTag";
import { Switch } from "../../../../shared/ui/Switch";
import { remoteMcpOAuthRequest } from "../../../abilities/cli/catalog/remoteMcpLogin";
import { sourceI18nId } from "../../../issues/platformSource";
import {
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../../ui/settingsStyles";
import { ExtSourceRow } from "./ExtSourceRow";
import {
  canLogin,
  EXT_I18N,
  EXT_TEST_ID,
  isRemote,
  sourceBlockedKey,
  toolStateTone,
  type ToolState,
} from "./extSourcesModel";
import { ExtToolHint } from "./ExtToolHint";

const ICON_BUTTON_CLASS =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-chat-control text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary";
const TOOL_ICON_CLASS =
  "flex h-8 w-8 shrink-0 items-center justify-center rounded-chat-control bg-chat-inset text-fg-secondary";

export interface ExtToolCardProps {
  view: CliCatalogView;
  name: string;
  state: ToolState;
  auth: CliAuthStatus | undefined;
  entry: CliToolEntry | null;
  sources: ExtSourceStatus[];
  onInstall: () => void;
  onLogin: () => void;
  onRecheck: () => Promise<void>;
  onToolEnabled: (name: string, enabled: boolean) => Promise<void>;
  onSourceEnabled: (source: string, enabled: boolean) => Promise<void>;
  onSourceRefresh: (source: string) => Promise<void>;
}

function ToolSubline({ view, auth, entry }: Pick<ExtToolCardProps, "view" | "auth" | "entry">) {
  const { t } = useTranslation("settings");
  if (isRemote(view)) return <>{t(`${EXT_I18N}.tools.remote`)}</>;
  const parts: string[] = [];
  if (auth?.accountLabel) parts.push(auth.accountLabel);
  const version = entry?.version ?? view.version;
  if (view.bin) parts.push(`${view.bin} ${version ?? ""}`.trim());
  if (view.source)
    parts.push(t(`${EXT_I18N}.tools.via.${view.source}`, { defaultValue: view.source }));
  return <>{parts.join(" · ")}</>;
}

export function ExtToolCard(props: ExtToolCardProps) {
  const { view, name, state, auth, entry, sources } = props;
  const { t } = useTranslation("settings");
  const { t: tPages } = useTranslation("pages");
  const [busy, setBusy] = useState(false);
  const remote = isRemote(view);
  const blockedKey = sourceBlockedKey(view, state);
  // 远程连接的 OAuth 命令（P2b）还没接上：拿不到请求就不给「连接」。
  const loginable = canLogin(state) && (!remote || remoteMcpOAuthRequest(view) !== null);
  const relogin = state === "needs_relogin" || state === "login_failed";
  const pausedNames = sources
    .filter((source) => source.pausedAuth)
    .map((source) => tPages(`issues.intake.source.${sourceI18nId(source.source)}`));
  const pausedText = (pausedNames.length > 0 ? pausedNames : [name]).join(
    t(`${EXT_I18N}.paused.separator`),
  );

  const toggleTool = (next: boolean) => {
    if (!entry) return;
    setBusy(true);
    props
      .onToolEnabled(entry.name, next)
      .catch((error: unknown) => logger.warn("[ext-sources] tool toggle failed", error))
      .finally(() => setBusy(false));
  };
  const refreshPaused = () => {
    for (const source of sources) void props.onSourceRefresh(source.source).catch(() => undefined);
  };

  return (
    <div data-testid={EXT_TEST_ID.tool} data-catalog-id={view.id}>
      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <span className={TOOL_ICON_CLASS}>
          {remote ? <Plug size={16} /> : <SquareTerminal size={16} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-body font-medium text-fg">
            <span className="truncate">{name}</span>
            <StatusTag tone={toolStateTone(state)}>{t(`${EXT_I18N}.auth.${state}`)}</StatusTag>
          </div>
          <p className="mt-0.5 font-mono text-caption text-fg-muted">
            <ToolSubline view={view} auth={auth} entry={entry} />
          </p>
          <ExtToolHint view={view} state={state} installedVersion={entry?.version ?? null} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {entry && state !== "not_installed" ? (
            <button
              type="button"
              className={ICON_BUTTON_CLASS}
              aria-label={t(`${EXT_I18N}.auth.recheck`)}
              title={t(`${EXT_I18N}.auth.recheck`)}
              onClick={() => void props.onRecheck()}
            >
              <RefreshCw size={14} />
            </button>
          ) : null}
          {state === "not_installed" && !remote ? (
            <button
              type="button"
              className={SETTINGS_PRIMARY_BUTTON_CLASS}
              onClick={props.onInstall}
            >
              <Download size={14} />
              {t(`${EXT_I18N}.tools.install`)}
            </button>
          ) : null}
          {state === "unsupported_version" ? (
            <button
              type="button"
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              onClick={props.onInstall}
            >
              {t(`${EXT_I18N}.version.relocate`)}
            </button>
          ) : null}
          {loginable && state !== "needs_relogin" ? (
            <button
              type="button"
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              onClick={props.onLogin}
            >
              <LogIn size={14} />
              {remote
                ? t(`${EXT_I18N}.login.${state === "connect_failed" ? "reconnect" : "connect"}`)
                : t(`${EXT_I18N}.login.${relogin ? "retry" : "start"}`)}
            </button>
          ) : null}
          {entry ? (
            <Switch
              checked={entry.enabled !== false}
              disabled={busy}
              ariaLabel={t(`${EXT_I18N}.tools.enable`)}
              onChange={toggleTool}
            />
          ) : null}
        </div>
      </div>
      {state === "needs_relogin" ? (
        <div className="px-4 pb-3.5 pl-14">
          <InlineAlert
            tone="warning"
            icon={<AlertTriangle size={14} />}
            actions={
              <>
                <button
                  type="button"
                  className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
                  onClick={props.onLogin}
                >
                  {t(`${EXT_I18N}.paused.relogin`)}
                </button>
                <button
                  type="button"
                  className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
                  onClick={refreshPaused}
                >
                  {t(`${EXT_I18N}.paused.refresh`)}
                </button>
              </>
            }
          >
            <div>{t(`${EXT_I18N}.paused.body`, { sources: pausedText })}</div>
            <div>{t(`${EXT_I18N}.paused.often`)}</div>
          </InlineAlert>
        </div>
      ) : null}
      {sources.map((source) => (
        <div key={source.source} className="border-t border-chat-divider">
          <ExtSourceRow
            source={source}
            toolState={state}
            blockedKey={blockedKey}
            onToggle={props.onSourceEnabled}
            onRefresh={props.onSourceRefresh}
          />
        </div>
      ))}
    </div>
  );
}
