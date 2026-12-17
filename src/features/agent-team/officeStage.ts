import { LIMB_POSE } from "./limbPoses";
import {
  LEAD_ACTOR,
  snapshotOf,
  tabletLook,
  translate,
  type Actor,
  type ActorLook,
  type DirectorSnapshot,
} from "./officeDirectorTypes";
import { PANTRY_SPOT_X } from "./officeSceneLayout";
import {
  animateWalk,
  floorAt,
  LEAD_STAND,
  route,
  seatStand,
  standAt,
  type Position,
  type Spot,
} from "./officeWalk";
import type { RoleMood } from "./roleMood";

/**
 * 办公室里人的基本动作：走过去、站起、坐下、换样子、等一会儿。
 *
 * 每段剧本拿着开始时的 `gen`，人一换剧本 `gen` 就加一，旧剧本的等待和走路随之作废。
 */
export class OfficeStage {
  protected actors = new Map<string, Actor>();
  protected disposed = false;
  private nodes = new Map<string, SVGGraphicsElement>();
  private listeners = new Set<() => void>();
  private snapshot: DirectorSnapshot = {};
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    protected readonly motion: boolean,
    protected readonly random: () => number = Math.random,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  bindNode(id: string, node: SVGGraphicsElement | null) {
    if (node) this.nodes.set(id, node);
    else this.nodes.delete(id);
  }

  dispose() {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const actor of this.actors.values()) actor.gen += 1;
  }

  /** 只有负责人和第一排的人会走；后排在座位上冒气泡。 */
  protected walkable(actor: Actor | undefined): boolean {
    return actor?.id === LEAD_ACTOR || actor?.member?.row === 0;
  }

  protected goSit(actor: Actor, gen: number, tablet: boolean, mood?: RoleMood) {
    if (actor.seated) return Promise.resolve(actor.gen === gen);
    const member = actor.member;
    if (!member) return Promise.resolve(false);
    const look = tablet
      ? tabletLook(true)
      : { mood, pose: mood ? LIMB_POSE.WALK_HOLD : LIMB_POSE.WALK };
    return this.walkTo(actor, gen, seatStand(member.seatX, member.row), look);
  }

  protected async walkTo(actor: Actor, gen: number, spot: Spot, look: ActorLook) {
    if (actor.seated) this.standUp(actor);
    actor.look = look;
    actor.visiting = undefined;
    this.emit();
    const points = route(floorAt(actor.y, actor.size), spot).map((point) =>
      standAt(point, actor.size),
    );
    const arrived = await animateWalk(
      { x: actor.x, y: actor.y },
      points,
      (position) => this.place(actor, position),
      () => actor.gen === gen && !this.disposed,
      this.motion,
    );
    if (arrived) this.emit();
    return arrived;
  }

  protected sit(actor: Actor, look: ActorLook, at?: Position) {
    actor.seated = true;
    if (at) Object.assign(actor, at);
    this.look(actor, look);
  }

  protected look(actor: Actor, look: ActorLook) {
    actor.look = look;
    this.emit();
  }

  protected takePantry(actor: Actor): number | undefined {
    const taken = new Set([...this.actors.values()].map((other) => other.pantry));
    actor.pantry = PANTRY_SPOT_X.find((x) => !taken.has(x));
    return actor.pantry;
  }

  protected pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.random() * list.length) % list.length];
  }

  protected sleep(actor: Actor, gen: number, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve(actor.gen === gen && !this.disposed);
      }, ms);
      this.timers.add(timer);
    });
  }

  protected emit() {
    if (this.disposed) return;
    this.snapshot = snapshotOf(this.actors.values());
    for (const listener of this.listeners) listener();
  }

  private standUp(actor: Actor) {
    const member = actor.member;
    const spot = member ? seatStand(member.seatX, member.row) : LEAD_STAND;
    Object.assign(actor, standAt(spot, actor.size), { seated: false });
  }

  private place(actor: Actor, position: Position) {
    actor.x = position.x;
    actor.y = position.y;
    this.nodes.get(actor.id)?.setAttribute("transform", translate(position));
  }
}
