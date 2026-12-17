/**
 * 插件 / MCP 服务 / MCP 工具 / CLI 包裹的悬停卡（UIUX 稿第 3 节表格）：头部类型标签 + 名字，
 * 描述，键值信息，底部状态行。按「当前」状态画：已移除的写明「本机已经找不到」，不可用的写原因
 * 并给「去处理 ›」，可用的给「在能力页查看 ›」（等同双击）。
 *
 * 插件卡的信息行是插件 ID、版本、接入方式；接入方式与「/」菜单同一口径（常驻 / 按需 /
 * 工作区，叠加本对话是否已接入 / 已打开），见 `usePluginAccess`。
 */
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { CapabilityRef } from "../../../../entities/chat";
import { parseMcpToolName, toolAnnotationFlags } from "../../../abilities/mcp/mcpView";
import type { ChatChipCardActions } from "../../chips/ChatChip";
import {
  ChipCardLayout,
  type ChipCardFlag,
  type ChipCardRow,
  type ChipCardStatus,
} from "../../chips/ChipCardLayout";
import { mcpToolLabel } from "../ref/capabilityChip";
import {
  useCapabilitySnapshotStore,
  type CapabilityLookup,
} from "../catalog/capabilitySnapshotStore";
import { capabilityNoticeI18nKey, capabilityReasonI18nKey } from "../catalog/capabilitySources";
import type { CapabilityStatus } from "./capabilityStatus";
import { usePluginAccess, type PluginAccessLabel } from "./usePluginAccess";
import {
  CAPABILITY_FIX_CODE,
  CAPABILITY_FIX_NOTICE_CODE,
  CAPABILITY_I18N_FIX,
  CAPABILITY_KIND,
  CAPABILITY_NOTICE,
  CAPABILITY_REASON,
} from "../ref/constants";

const CARD_I18N = "chip.card.";
/** 注解里算「有破坏性」的那一项（标签用危险色）。 */
const DANGER_FLAG = "destructive";
const SECRET_SEPARATOR = ", ";

export interface CapabilityChipCardProps {
  reference: CapabilityRef;
  status: CapabilityStatus;
  lookup: CapabilityLookup;
  actions: ChatChipCardActions;
  /** 输入框里模式拦截时的「切到 Agent ›」；已发气泡不传。 */
  onSwitchToAgent?: () => void;
  /** 模式拦截时写出的当前模式名（输入框里，档位本身不给本地能力时）。 */
  modeLabel?: string;
  /** 包裹所属对话的锚点键；插件卡的「接入方式」按它看本对话是否已接入 / 已打开。 */
  threadKey?: string;
}

interface CardBody {
  name: string;
  description: string;
  rows: ChipCardRow[];
  flags: ChipCardFlag[];
}

function useCardBody(
  reference: CapabilityRef,
  status: CapabilityStatus,
  sources: CapabilityLookup["sources"],
  access: PluginAccessLabel | null,
  t: TFunction,
): CardBody {
  const serverName =
    reference.kind === CAPABILITY_KIND.MCP_TOOL
      ? (parseMcpToolName(reference.target)?.server ?? "")
      : reference.target;
  const server = sources.servers.find((entry) => entry.name === serverName) ?? null;
  const toolViews = useCapabilitySnapshotStore((s) => (server ? s.tools[server.id] : undefined));
  const base: CardBody = {
    name: status.item?.ref.title ?? reference.title,
    description: status.item?.description ?? "",
    rows: [],
    flags: [],
  };
  const row = (key: string, value: string): ChipCardRow => ({
    label: t(`${CARD_I18N}row.${key}`),
    value: value || t(`${CARD_I18N}none`),
  });
  switch (reference.kind) {
    case CAPABILITY_KIND.PLUGIN: {
      const record = sources.plugins.find((entry) => entry.plugin_id === reference.target);
      return {
        ...base,
        rows: [
          row("pluginId", reference.target),
          row("version", record?.version ?? ""),
          ...(access ? [row("access", t(`${CARD_I18N}access.${access}`))] : []),
        ],
      };
    }
    case CAPABILITY_KIND.MCP_SERVER: {
      if (!server) return base;
      const transport = t(`skills:mcp.transport.${server.transport}`, {
        defaultValue: server.transport,
      });
      return {
        ...base,
        description: base.description || transport,
        rows: [
          row("scope", t(`skills:mcp.scope.${server.scope}`, { defaultValue: server.scope })),
          row("transport", transport),
          row(
            "tools",
            t(`${CARD_I18N}toolCount`, {
              count: Math.max(server.toolCount - server.newToolCount, 0),
            }),
          ),
        ],
      };
    }
    case CAPABILITY_KIND.MCP_TOOL: {
      const view = toolViews?.find((entry) => entry.canonicalName === reference.target);
      const flags = view ? toolAnnotationFlags(view.annotations) : [];
      return {
        ...base,
        name: view?.name ?? mcpToolLabel(reference).tool,
        rows: [row("server", serverName), row("callName", reference.target)],
        flags: flags.map((flag) => ({
          label: t(`skills:mcp.annotation.${flag}`),
          danger: flag === DANGER_FLAG,
        })),
      };
    }
    case CAPABILITY_KIND.CLI: {
      const entry = sources.cli.find((tool) => tool.name === reference.target);
      if (!entry) return base;
      return {
        ...base,
        rows: [
          row("version", entry.version ?? ""),
          row("source", entry.npxSpec ?? entry.path ?? ""),
          row("secrets", (entry.secretEnvNames ?? []).join(SECRET_SEPARATOR)),
        ],
      };
    }
  }
}

function cardStatus(
  reference: CapabilityRef,
  status: CapabilityStatus,
  t: TFunction,
  actions: ChatChipCardActions,
  onSwitchToAgent?: () => void,
  modeLabel?: string,
): ChipCardStatus {
  if (status.level === "ok") {
    const onDemand = status.notice === CAPABILITY_NOTICE.CLI_ON_DEMAND;
    return {
      tone: "ok",
      text: onDemand
        ? t(capabilityNoticeI18nKey(CAPABILITY_NOTICE.CLI_ON_DEMAND))
        : t(`${CARD_I18N}status.ok.${reference.kind}`),
      action: { label: t(`${CARD_I18N}viewInAbilities`), onClick: actions.open },
    };
  }
  if (status.level === "warn") {
    return {
      tone: "warn",
      text: status.notice ? t(capabilityNoticeI18nKey(status.notice)) : "",
      action: {
        label: t(`${CAPABILITY_I18N_FIX}${CAPABILITY_FIX_NOTICE_CODE}`),
        onClick: actions.open,
      },
    };
  }
  const reason = status.reason ?? CAPABILITY_REASON.REMOVED;
  const followsServer =
    reference.kind === CAPABILITY_KIND.MCP_TOOL && !status.item && status.server;
  const reasonText = t(capabilityReasonI18nKey(reason));
  const text =
    reason === CAPABILITY_REASON.MODE_BLOCKED
      ? modeLabel
        ? t(`${CARD_I18N}status.modeBlockedNamed`, { mode: modeLabel })
        : t(`${CARD_I18N}status.modeBlocked`)
      : followsServer && reason !== CAPABILITY_REASON.REMOVED
        ? t(`${CARD_I18N}status.serverOff`, { reason: reasonText })
        : reasonText;
  const code = CAPABILITY_FIX_CODE[reason];
  const onClick = reason === CAPABILITY_REASON.MODE_BLOCKED ? onSwitchToAgent : actions.open;
  return {
    tone: "off",
    text,
    action: code && onClick ? { label: t(`${CAPABILITY_I18N_FIX}${code}`), onClick } : undefined,
  };
}

export function CapabilityChipCard({
  reference,
  status,
  lookup,
  actions,
  onSwitchToAgent,
  modeLabel,
  threadKey,
}: CapabilityChipCardProps) {
  const { t } = useTranslation(["chat", "skills"]);
  const access = usePluginAccess(status.item, threadKey);
  const body = useCardBody(reference, status, lookup.sources, access, t);
  const removed = status.reason === CAPABILITY_REASON.REMOVED && !status.server;
  const mono =
    reference.kind === CAPABILITY_KIND.CLI || reference.kind === CAPABILITY_KIND.MCP_TOOL;
  const switchToAgent = onSwitchToAgent
    ? () => {
        actions.close();
        onSwitchToAgent();
      }
    : undefined;
  return (
    <ChipCardLayout
      testId="capability-chip-card"
      kindLabel={t(`${CARD_I18N}kind.${reference.kind}`)}
      name={body.name}
      mono={mono}
      description={removed ? t(`${CARD_I18N}removedDesc`) : body.description}
      flags={removed ? [] : body.flags}
      rows={removed ? [] : body.rows}
      status={cardStatus(reference, status, t, actions, switchToAgent, modeLabel)}
    />
  );
}
