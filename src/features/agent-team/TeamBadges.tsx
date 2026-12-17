import { useTranslation } from "react-i18next";
import { MEMBER_STATE, ROLE_CAPABILITY } from "./constants";
import type { MemberState, RoleCapability } from "./types";

const BADGE_CLASS = "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-micro";

const CAPABILITY_CLASS: Record<RoleCapability, string> = {
  [ROLE_CAPABILITY.READONLY]: "bg-success-soft text-success",
  [ROLE_CAPABILITY.OPERABLE]: "bg-warning-soft text-warning",
};

const STATE_CLASS: Record<MemberState, string> = {
  [MEMBER_STATE.WORKING]: "bg-info-soft text-info",
  [MEMBER_STATE.IDLE]: "bg-surface-hover text-fg-muted",
  [MEMBER_STATE.DISMISSED]: "bg-danger-soft text-danger",
};

export function CapabilityBadge({ capability }: { capability: RoleCapability }) {
  const { t } = useTranslation("pages");
  return (
    <span className={`${BADGE_CLASS} ${CAPABILITY_CLASS[capability]}`}>
      {t(`agentTeam.capability.${capability}`)}
    </span>
  );
}

export function MemberStateBadge({ state }: { state: MemberState }) {
  const { t } = useTranslation("pages");
  return (
    <span className={`${BADGE_CLASS} ${STATE_CLASS[state]}`}>
      {state === MEMBER_STATE.WORKING && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      )}
      {t(`agentTeam.state.${state}`)}
    </span>
  );
}

export function TemporaryBadge() {
  const { t } = useTranslation("pages");
  return (
    <span className={`${BADGE_CLASS} bg-brand-500/10 text-brand-500`}>
      {t("agentTeam.state.temporary")}
    </span>
  );
}
