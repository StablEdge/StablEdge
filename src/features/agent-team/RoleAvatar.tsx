import { Crown } from "../../shared/ui/icons";
import { MEMBER_STATE, TEAM_MICRO_ICON_SIZE } from "./constants";
import { defaultAppearance, type RoleAppearance } from "./roleAppearance";
import { RoleFace } from "./RoleFace";
import type { RoleMood } from "./roleMood";
import { useTeamLibraryStore } from "./teamLibraryStore";
import type { MemberState } from "./types";

const SIZE_CLASS = {
  xs: "h-6 w-6",
  sm: "h-8 w-8",
  md: "h-10 w-10",
  lg: "h-12 w-12",
  xl: "h-24 w-24",
} as const;

const REST_CLASS = {
  xs: "h-6 w-6 rounded-md text-micro",
  sm: "h-8 w-8 rounded-lg text-caption",
} as const;

const LAMP_CLASS: Record<MemberState, string> = {
  [MEMBER_STATE.WORKING]: "bg-success",
  [MEMBER_STATE.IDLE]: "bg-fg-subtle",
  [MEMBER_STATE.DISMISSED]: "bg-danger",
};

/**
 * 角色头像：画出角色外观；负责人带皇冠，运行中的成员带状态灯。
 * 默认按 `roleId` 取角色库里的外观，编辑中的草稿通过 `appearance` 直接传入。
 */
export function RoleAvatar({
  roleId,
  name,
  appearance,
  mood,
  size = "md",
  lead = false,
  state,
}: {
  roleId: string;
  name: string;
  appearance?: RoleAppearance;
  mood?: RoleMood;
  size?: keyof typeof SIZE_CLASS;
  lead?: boolean;
  state?: MemberState;
}) {
  const saved = useTeamLibraryStore(
    (store) => store.roles.find((role) => role.id === roleId)?.appearance,
  );
  return (
    <span className="relative inline-flex shrink-0">
      <RoleFace
        appearance={appearance ?? saved ?? defaultAppearance(roleId)}
        mood={mood}
        label={name}
        className={SIZE_CLASS[size]}
      />
      {lead && (
        <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-brand-border bg-brand-soft text-brand">
          <Crown size={TEAM_MICRO_ICON_SIZE} />
        </span>
      )}
      {state && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface ${
            LAMP_CLASS[state]
          } ${state === MEMBER_STATE.WORKING ? "animate-pulse" : ""}`}
        />
      )}
    </span>
  );
}

/** 头像叠放，卡片上用来一眼看出团队里有谁。 */
export function AvatarStack({
  people,
  max = 5,
  size = "sm",
}: {
  people: { roleId: string; name: string; lead?: boolean }[];
  max?: number;
  size?: keyof typeof REST_CLASS;
}) {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  return (
    <div className="flex items-center gap-1">
      {shown.map((person) => (
        <RoleAvatar
          key={person.roleId}
          roleId={person.roleId}
          name={person.name}
          size={size}
          lead={person.lead}
        />
      ))}
      {rest > 0 && (
        <span
          className={`flex items-center justify-center bg-surface-active text-fg-muted ${REST_CLASS[size]}`}
        >
          +{rest}
        </span>
      )}
    </div>
  );
}
