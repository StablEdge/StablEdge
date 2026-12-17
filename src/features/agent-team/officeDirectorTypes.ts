import { LIMB_POSE, type LimbPose } from "./limbPoses";
import type { Consult, MoveEvent } from "./officeActivity";
import type { Position } from "./officeWalk";
import { ROLE_MOOD, type RoleMood } from "./roleMood";

/** 负责人在调度器里的 id；不和角色 id 撞。 */
export const LEAD_ACTOR = "@lead";
export const BUBBLE = { ASK: "ask", REPLY: "reply", TASK: "task", OK: "ok" } as const;
export type Bubble = (typeof BUBBLE)[keyof typeof BUBBLE];
export const ACTOR_MODE = {
  WORKING: "working",
  QUEUED: "queued",
  IDLE: "idle",
  FAINT: "faint",
} as const;
export type ActorMode = (typeof ACTOR_MODE)[keyof typeof ACTOR_MODE];

const TABLET_PROGRESS = 50;

export interface ActorLook {
  mood?: RoleMood;
  pose: LimbPose;
  faint?: boolean;
  tablet?: number;
}

export interface ActorView {
  /** 坐在自己的工位 / 办公椅上，由工位画；否则在 `x`、`y` 站着或走着。 */
  seated: boolean;
  x: number;
  y: number;
  size: number;
  look: ActorLook;
  bubble?: Bubble;
  inPantry: boolean;
}

export type DirectorSnapshot = Readonly<Record<string, ActorView>>;

export interface DirectorMember {
  id: string;
  seatX: number;
  row: number;
  mode: ActorMode;
  /** 干活时的表情（想思路 / 专注 / 快好了）。 */
  workMood: RoleMood;
}

export interface DirectorInput {
  members: DirectorMember[];
  leadBusy: boolean | null;
  consults: Consult[];
  events: MoveEvent[];
}

export interface Actor {
  id: string;
  size: number;
  member?: DirectorMember;
  x: number;
  y: number;
  seated: boolean;
  look: ActorLook;
  bubble?: Bubble;
  /** 走到了谁身边在说话；对方冒「在回答」。 */
  visiting?: string;
  pantry?: number;
  gen: number;
  intent: string;
  /** 一次性的剧本（问负责人、被叫回座位）在演，状态变了也先不换。 */
  override: boolean;
}

export function translate({ x, y }: Position): string {
  return `translate(${x.toFixed(1)} ${y.toFixed(1)})`;
}

export function workLook(mood: RoleMood): ActorLook {
  return {
    mood,
    pose: mood === ROLE_MOOD.THINKING ? LIMB_POSE.SEATED_RESTING : LIMB_POSE.SEATED_TYPING,
  };
}

export function tabletLook(walking: boolean, progress = TABLET_PROGRESS): ActorLook {
  return {
    mood: ROLE_MOOD.FOCUSED,
    pose: walking ? LIMB_POSE.TABLET_WALK : LIMB_POSE.TABLET_STAND,
    tablet: progress,
  };
}

/** 界面要画的样子：被人走过来说话的那位头上冒「在回答」。 */
export function snapshotOf(actors: Iterable<Actor>): DirectorSnapshot {
  const list = [...actors];
  const visited = new Set(list.flatMap((actor) => (actor.visiting ? [actor.visiting] : [])));
  const next: Record<string, ActorView> = {};
  for (const actor of list) {
    next[actor.id] = {
      seated: actor.seated,
      x: actor.x,
      y: actor.y,
      size: actor.size,
      look: actor.look,
      bubble: actor.bubble ?? (visited.has(actor.id) ? BUBBLE.REPLY : undefined),
      inPantry: actor.pantry !== undefined && !actor.seated,
    };
  }
  return next;
}
