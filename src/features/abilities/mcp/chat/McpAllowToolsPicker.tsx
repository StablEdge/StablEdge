import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { McpToolView } from "../../../../generated/commands";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../../chat/surface/chatSurfaceStyles";
import {
  ALLOW_CHOICE,
  ALLOW_CHOICES,
  TEST_ID_ALLOW_PICKER,
  TOOL_HINT_TAG,
  type AllowChoice,
} from "../constantsAllow";
import { mcpApi, mcpErrorText } from "../mcpApi";
import { toolHintTag } from "../mcpMayModify";
import { McpAllowToolsTable } from "./McpAllowToolsTable";

const TEXT_CLASS = "text-caption text-fg-muted";

function readOnlyNames(tools: readonly McpToolView[]): Set<string> {
  return new Set(
    tools
      .filter((tool) => toolHintTag(tool.annotations) === TOOL_HINT_TAG.READ_ONLY)
      .map((tool) => tool.name),
  );
}

/**
 * 拿到工具后选哪些免确认（设计稿 ③b）。默认「每次都问」，和现在一致；勾选结果写成
 * 「始终允许此工具」规则，和确认卡上点的是同一种，能在能力中心 › MCP 的规则里逐条撤销。
 * 「全部工具」要再确认一次，只给现有工具各写一条，不改服务器级规则，以后新增的工具仍要问。
 */
export function McpAllowToolsPicker({
  serverId,
  serverName,
  tools,
  onLater,
  onSaved,
  trailing,
}: {
  serverId: string;
  serverName: string;
  tools: readonly McpToolView[];
  onLater: () => void;
  onSaved: (tools: McpToolView[]) => void;
  /** 按钮行末尾的链接（在能力中心打开）。 */
  trailing: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const [choice, setChoice] = useState<AllowChoice>(ALLOW_CHOICE.ASK);
  const [picked, setPicked] = useState<Set<string>>(() => readOnlyNames(tools));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const names =
    choice === ALLOW_CHOICE.ALL
      ? tools.map((tool) => tool.name)
      : choice === ALLOW_CHOICE.PICKED
        ? [...picked]
        : [];
  const noneReadOnly = readOnlyNames(tools).size === 0;

  const pick = (next: AllowChoice) => {
    setChoice(next);
    setConfirming(false);
  };

  const save = async () => {
    if (choice === ALLOW_CHOICE.ALL && !confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await mcpApi.allowTools(serverId, names);
      setSaved(names.length);
      onSaved(await mcpApi.listTools(serverId, false));
    } catch (e) {
      logger.error("[mcp] allow tools from install card failed:", e);
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (saved !== null) {
    return (
      <div className="grid gap-2">
        <p className={TEXT_CLASS}>{t("abilityInstall.followUp.saved", { picked: saved })}</p>
        <div className="flex flex-wrap items-center gap-1.5">{trailing}</div>
      </div>
    );
  }

  return (
    <div data-testid={TEST_ID_ALLOW_PICKER} className="grid gap-2">
      <p className={TEXT_CLASS}>
        {t("abilityInstall.followUp.enabledCount", { total: tools.length })}
      </p>
      <div role="radiogroup" className="grid gap-1.5 text-body text-fg">
        {ALLOW_CHOICES.map((item) => (
          <label key={item} className="flex cursor-pointer items-start gap-2">
            <input
              type="radio"
              name={`mcp-allow-${serverId}`}
              className="mt-1 shrink-0"
              checked={choice === item}
              onChange={() => pick(item)}
            />
            <span className="grid">
              {t(`abilityInstall.followUp.choice.${item}`, { name: serverName })}
              <small className={TEXT_CLASS}>
                {t(`abilityInstall.followUp.choiceHint.${item}`)}
              </small>
            </span>
          </label>
        ))}
      </div>
      {choice === ALLOW_CHOICE.PICKED && (
        <McpAllowToolsTable tools={tools} picked={picked} onChange={setPicked} />
      )}
      {choice === ALLOW_CHOICE.PICKED && (
        <InlineAlert tone="info">
          {t(
            noneReadOnly
              ? "abilityInstall.followUp.hintUndeclared"
              : "abilityInstall.followUp.hint",
          )}
        </InlineAlert>
      )}
      {confirming && (
        <InlineAlert tone="warning" role="alert">
          {t("abilityInstall.followUp.confirmAll", { name: serverName, total: tools.length })}
        </InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy || names.length === 0}
          onClick={() => void save()}
          className={CHAT_BUTTON_PRIMARY_CLASS}
        >
          {confirming
            ? t("abilityInstall.followUp.confirmAllButton", { total: names.length })
            : t("abilityInstall.followUp.save", { picked: names.length })}
        </button>
        <button
          type="button"
          onClick={confirming ? () => setConfirming(false) : onLater}
          className={CHAT_BUTTON_GHOST_CLASS}
        >
          {confirming ? t("abilityInstall.followUp.back") : t("abilityInstall.followUp.later")}
        </button>
        {trailing}
      </div>
    </div>
  );
}
