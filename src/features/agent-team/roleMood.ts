import { MEMBER_STATE } from "./constants";
import type { RoleAppearance } from "./roleAppearance";
import type { RunMember } from "./types";

/**
 * 干活时的表情包：形状和颜色是角色自己的，五官和小道具按状态换。
 * 工作中再按进度分三档：刚开始在想、中段埋头干、快做完了；
 * 没活干就喝水、玩手机或者摸鱼。办公室场景里做哪一种、在哪儿做隔一会儿随机换（`officeDirector`），
 * 这里按角色给一个固定的，供不动的地方（成员卡片、外观预览）用。
 */
export const ROLE_MOOD = {
  THINKING: "thinking",
  FOCUSED: "focused",
  ALMOST: "almost",
  QUEUED: "queued",
  DRINK: "drink",
  PHONE: "phone",
  FISH: "fish",
  LEFT: "left",
} as const;

export type RoleMood = (typeof ROLE_MOOD)[keyof typeof ROLE_MOOD];
export const ROLE_MOODS = Object.values(ROLE_MOOD);
export const SLACK_MOODS = [ROLE_MOOD.DRINK, ROLE_MOOD.PHONE, ROLE_MOOD.FISH] as const;

const THINKING_BELOW = 30;
const ALMOST_FROM = 80;

export const MOOD_FACE: Record<RoleMood, Pick<RoleAppearance, "eyes" | "mouth">> = {
  [ROLE_MOOD.THINKING]: { eyes: "side", mouth: "small" },
  [ROLE_MOOD.FOCUSED]: { eyes: "focus", mouth: "flat" },
  [ROLE_MOOD.ALMOST]: { eyes: "happy", mouth: "smile" },
  [ROLE_MOOD.QUEUED]: { eyes: "googly", mouth: "o" },
  [ROLE_MOOD.DRINK]: { eyes: "closed", mouth: "o" },
  [ROLE_MOOD.PHONE]: { eyes: "wink", mouth: "smile" },
  [ROLE_MOOD.FISH]: { eyes: "happy", mouth: "tongue" },
  [ROLE_MOOD.LEFT]: { eyes: "dizzy", mouth: "frown" },
};

export function withMood(appearance: RoleAppearance, mood: RoleMood | undefined): RoleAppearance {
  return mood ? { ...appearance, ...MOOD_FACE[mood] } : appearance;
}

export function isSlacking(mood: RoleMood): boolean {
  return (SLACK_MOODS as readonly RoleMood[]).includes(mood);
}

function slackMood(roleId: string): RoleMood {
  let hash = 0;
  for (const char of roleId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return SLACK_MOODS[hash % SLACK_MOODS.length];
}

export function memberMood(member: RunMember): RoleMood {
  if (member.state === MEMBER_STATE.DISMISSED) return ROLE_MOOD.LEFT;
  if (member.state === MEMBER_STATE.WORKING) {
    const progress = member.progress;
    if (progress === undefined) return ROLE_MOOD.FOCUSED;
    if (progress < THINKING_BELOW) return ROLE_MOOD.THINKING;
    return progress >= ALMOST_FROM ? ROLE_MOOD.ALMOST : ROLE_MOOD.FOCUSED;
  }
  return member.queue.length > 0 ? ROLE_MOOD.QUEUED : slackMood(member.roleId);
}

/** 该停动效时（见 shared/ui/motion），表情只换脸不动。 */
export { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";
