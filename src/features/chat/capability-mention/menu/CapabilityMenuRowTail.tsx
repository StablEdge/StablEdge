/**
 * 「/」菜单行的行尾：不可用的行是原因 +「去处理 ›」（没有去处理的只写原因）；可用的行依次是
 * 插件接入方式标签（常驻 / 按需 / 工作区，正在打开时换成「正在打开…」）、提醒 / 版本标签、
 * 「N 个工具 ›」展开钮、图钉。行内按钮的按下不抢输入框焦点、不冒到行上触发插入。
 */
import type { MouseEvent } from "react";
import { ChevronRight, Pin, Unplug } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  SKILL_MENU_PIN_CLASS,
  SKILL_MENU_PIN_IDLE_ACTIVE_CLASS,
  SKILL_MENU_PIN_IDLE_CLASS,
  SKILL_MENU_PIN_ON_CLASS,
} from "../../../../components/Chat/SkillSuggestMenu";
import {
  CAP_MENU_EXPAND_CLASS,
  CAP_MENU_EXPAND_ICON_CLASS,
  CAP_MENU_EXPAND_ICON_OPEN_CLASS,
  CAP_MENU_LINK_CLASS,
  CAP_MENU_SMALL_ICON_SIZE,
  CAP_MENU_TAG_CLASS,
  CAP_MENU_TAG_ICON_SIZE,
  CAP_MENU_TAG_INFO_CLASS,
  CAP_MENU_TAG_WARN_CLASS,
} from "./capabilityMenuClasses";
import type { CapabilityMenuEntry, CapabilityMenuSelectableRow } from "./capabilityMenuRows";
import {
  activationMode,
  usePluginActivationStore,
} from "../../../plugin-workspace/pluginActivationStore";
import {
  capabilityNoticeI18nKey,
  capabilityReasonI18nKey,
  type CapabilityItem,
} from "../catalog/capabilitySources";
import {
  CAPABILITY_FIX_CODE,
  CAPABILITY_I18N_FIX,
  CAPABILITY_NOTICE,
  PLUGIN_MODE_RESIDENT,
} from "../ref/constants";

const PIN_ICON_SIZE = 14;
const PIN_ON_ICON_CLASS = "fill-current";
const MENU_I18N = "composer.capMenu.";

export interface CapabilityMenuRowProps {
  row: CapabilityMenuSelectableRow;
  idx: number;
  active: boolean;
  query: string;
  pinned: boolean;
  toolCount: number | null;
  /** CLI 行尾的版本号。 */
  versionTag: string | null;
  /** 这一行的工作区正在打开。 */
  opening?: boolean;
  onHover: (idx: number) => void;
  onPick: (row: CapabilityMenuSelectableRow) => void;
  onTogglePin: (key: string) => void;
  onToggleExpand: (serverId: string, next: boolean) => void;
}

/** 行内按钮的按下不抢输入框焦点、不冒到行上触发插入。 */
function swallow(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export function OffTail({ entry, onFix }: { entry: CapabilityMenuEntry; onFix: () => void }) {
  const { t } = useTranslation("chat");
  const reason = entry.item?.reason;
  if (!reason) return null;
  const code = CAPABILITY_FIX_CODE[reason];
  return (
    <>
      <span className={CAP_MENU_TAG_WARN_CLASS}>{t(capabilityReasonI18nKey(reason))}</span>
      {code && (
        <button
          type="button"
          tabIndex={-1}
          className={CAP_MENU_LINK_CLASS}
          onMouseDown={swallow}
          onClick={(event) => {
            swallow(event);
            onFix();
          }}
        >
          {t(`${CAPABILITY_I18N_FIX}${code}`)}
          {" ›"}
        </button>
      )}
    </>
  );
}

/** 插件行尾的接入方式（稿第 1 节 / ⑥）：常驻 / 按需 / 工作区；正在打开工作区时换成「正在打开…」。 */
function PluginAccessTag({ item, opening }: { item: CapabilityItem; opening: boolean }) {
  const { t } = useTranslation("chat");
  const resident = usePluginActivationStore(
    (s) => activationMode(s, item.ref.target) === PLUGIN_MODE_RESIDENT,
  );
  const tag = opening
    ? "opening"
    : item.pluginAccess === "workspace"
      ? "workspace"
      : resident
        ? "resident"
        : "onDemand";
  return (
    <span className={CAP_MENU_TAG_CLASS} data-tag={tag}>
      {t(`${MENU_I18N}tag.${tag}`)}
    </span>
  );
}

export function UsableTail({
  row,
  entry,
  active,
  pinned,
  toolCount,
  versionTag,
  opening = false,
  onTogglePin,
  onToggleExpand,
}: CapabilityMenuRowProps & { entry: CapabilityMenuEntry }) {
  const { t } = useTranslation("chat");
  const notice = entry.item?.notice ?? null;
  const serverId = row.type === "item" && entry.kind === "mcp" ? entry.item?.serverId : undefined;
  const expanded = row.type === "item" && row.expanded;
  const pinLabel = t(pinned ? "composer.skillMenu.unpin" : "composer.skillMenu.pin");
  const pinState = pinned
    ? SKILL_MENU_PIN_ON_CLASS
    : active
      ? SKILL_MENU_PIN_IDLE_ACTIVE_CLASS
      : SKILL_MENU_PIN_IDLE_CLASS;
  return (
    <>
      {entry.item?.pluginAccess && <PluginAccessTag item={entry.item} opening={opening} />}
      {notice && notice !== CAPABILITY_NOTICE.CLI_ON_DEMAND && (
        <span className={CAP_MENU_TAG_WARN_CLASS}>
          <Unplug size={CAP_MENU_TAG_ICON_SIZE} aria-hidden />
          {t(capabilityNoticeI18nKey(notice))}
        </span>
      )}
      {notice === CAPABILITY_NOTICE.CLI_ON_DEMAND ? (
        <span className={CAP_MENU_TAG_INFO_CLASS}>{t(capabilityNoticeI18nKey(notice))}</span>
      ) : (
        versionTag && <span className={CAP_MENU_TAG_CLASS}>{versionTag}</span>
      )}
      {serverId && (
        <button
          type="button"
          tabIndex={-1}
          aria-expanded={expanded}
          className={CAP_MENU_EXPAND_CLASS}
          onMouseDown={swallow}
          onClick={(event) => {
            swallow(event);
            onToggleExpand(serverId, !expanded);
          }}
        >
          {toolCount !== null && t(`${MENU_I18N}toolCount`, { count: toolCount })}
          <ChevronRight
            size={CAP_MENU_SMALL_ICON_SIZE}
            className={`${CAP_MENU_EXPAND_ICON_CLASS} ${expanded ? CAP_MENU_EXPAND_ICON_OPEN_CLASS : ""}`}
          />
        </button>
      )}
      {entry.pack && (
        <span className={CAP_MENU_TAG_CLASS}>
          {t(`${MENU_I18N}packMembers`, { count: entry.pack.memberCount })}
        </span>
      )}
      {/* 功力包的置顶在能力中心里改（存在宿主），菜单行不给置顶按钮。 */}
      {row.type === "item" && !entry.pack && (
        <button
          type="button"
          aria-label={pinLabel}
          aria-pressed={pinned}
          title={pinLabel}
          tabIndex={-1}
          onMouseDown={swallow}
          onClick={(event) => {
            swallow(event);
            onTogglePin(entry.pinKey);
          }}
          className={`${SKILL_MENU_PIN_CLASS} ${pinState}`}
        >
          <Pin size={PIN_ICON_SIZE} className={pinned ? PIN_ON_ICON_CLASS : undefined} />
        </button>
      )}
    </>
  );
}
