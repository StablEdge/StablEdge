import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, ShieldCheck } from "../../../../shared/ui/icons";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import {
  CHAT_BLOCK_DIVIDER_CLASS,
  CHAT_BLOCK_FOOTER_PAD_CLASS,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../../chat/surface/chatSurfaceStyles";
import { MCP_TOOL_CARD_ICON_SIZE } from "../constants";
import {
  FOLLOW_UP_PHASE,
  FOLLOW_UP_STEP_TOOLS,
  FOLLOW_UP_STEP_TOTAL,
  FOLLOW_UP_STEP_TRUST,
  TEST_ID_INSTALL_FOLLOW_UP,
} from "../constantsAllow";
import { requestMcpServerFocus } from "../mcpFocusRequestStore";
import { TrustCardBody } from "../McpTrustCardDialog";
import { McpAllowToolsPicker } from "./McpAllowToolsPicker";
import { useInstallFollowUp } from "./useInstallFollowUp";

const LINK_CLASS = "text-micro text-fg-muted hover:text-fg-secondary hover:underline";
const TEXT_CLASS = "text-caption text-fg-muted";

/**
 * 安装卡批准后的「下一步」（设计稿 ② / ③）：在同一张卡里信任并启用，再显示正在获取工具；
 * 不用离开对话去设置页。「以后再说」与现在的行为一样，什么都不改。拿到工具后选哪些免确认（③b）。
 *
 * `onDone`：这一步没事可做了就通知一次（用户点了以后再说、工具选完保存、已就绪但没有可选的工具、
 * 或服务器早已信任），安装卡的结局行据此自动收起（统一卡片 S4）。服务器还没写入时不算完。
 */
export function McpInstallFollowUp({
  serverName,
  onDone,
}: {
  serverName: string;
  onDone?: (serverName: string) => void;
}) {
  const { t } = useTranslation("chat");
  const state = useInstallFollowUp(serverName);
  const { phase, detail, tools, error, busy } = state;
  const ready = phase === FOLLOW_UP_PHASE.READY;
  const pickable = ready && !!detail && !!tools && tools.length > 0;
  const done =
    phase === FOLLOW_UP_PHASE.DISMISSED ||
    (phase === null && state.server !== null) ||
    (ready && !pickable);
  useEffect(() => {
    if (done) onDone?.(serverName);
  }, [done, onDone, serverName]);
  if (!phase || phase === FOLLOW_UP_PHASE.DISMISSED) return null;
  const trusting = phase === FOLLOW_UP_PHASE.TRUST;
  const step = trusting ? FOLLOW_UP_STEP_TRUST : FOLLOW_UP_STEP_TOOLS;
  const card = detail?.trustCard ?? null;
  const blocked = !card || card.problems.length > 0;
  const openLink = (
    <button type="button" onClick={() => requestMcpServerFocus(serverName)} className={LINK_CLASS}>
      {t("abilityInstall.followUp.openSettings")}
    </button>
  );
  return (
    <div
      data-testid={TEST_ID_INSTALL_FOLLOW_UP}
      className={`grid gap-2 border-t ${CHAT_BLOCK_DIVIDER_CLASS} ${CHAT_BLOCK_FOOTER_PAD_CLASS}`}
    >
      <div className="flex items-center gap-2 text-caption font-medium text-fg-secondary">
        <ShieldCheck size={MCP_TOOL_CARD_ICON_SIZE} className="shrink-0 text-fg-muted" />
        <span className="min-w-0 truncate">
          {trusting
            ? t("abilityInstall.followUp.trustTitle", { name: serverName })
            : t("abilityInstall.followUp.toolsTitle")}
        </span>
        <span className="ml-auto text-micro font-normal tabular-nums text-fg-subtle">
          {t("abilityInstall.followUp.step", { step, total: FOLLOW_UP_STEP_TOTAL })}
        </span>
      </div>
      {trusting && card && <TrustCardBody card={card} />}
      {trusting && !card && !error && (
        <p className={TEXT_CLASS}>{t("abilityInstall.followUp.loading", { name: serverName })}</p>
      )}
      {phase === FOLLOW_UP_PHASE.FETCHING && (
        <div className="grid gap-1">
          <p className={`flex items-center gap-2 ${TEXT_CLASS}`}>
            {!error && <Loader2 size={MCP_TOOL_CARD_ICON_SIZE} className="animate-spin" />}
            {t("abilityInstall.followUp.fetching", { name: serverName })}
          </p>
          <p className="text-micro text-fg-subtle">{t("abilityInstall.followUp.fetchingHint")}</p>
        </div>
      )}
      {pickable && detail && tools && (
        <McpAllowToolsPicker
          serverId={detail.record.id}
          serverName={serverName}
          tools={tools}
          onLater={state.dismiss}
          onSaved={(saved) => {
            state.setTools(saved);
            onDone?.(serverName);
          }}
          trailing={openLink}
        />
      )}
      {ready && !pickable && (
        <p className={TEXT_CLASS}>
          {t("abilityInstall.followUp.ready", { total: tools?.length ?? 0 })}
        </p>
      )}
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      {!pickable && (
        <div className="flex flex-wrap items-center gap-1.5">
          {trusting && (
            <button
              type="button"
              disabled={busy || blocked}
              onClick={() => void state.trust()}
              className={CHAT_BUTTON_PRIMARY_CLASS}
            >
              {t("abilityInstall.followUp.trust")}
            </button>
          )}
          {!ready && (
            <button type="button" onClick={state.dismiss} className={CHAT_BUTTON_GHOST_CLASS}>
              {t("abilityInstall.followUp.later")}
            </button>
          )}
          {openLink}
        </div>
      )}
    </div>
  );
}
