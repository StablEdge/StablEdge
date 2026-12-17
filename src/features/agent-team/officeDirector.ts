/**
 * 办公室里的人怎么动：每个人按此刻的状态跑一段剧本，状态变了就换剧本。
 *
 * - 干活、排队：回到工位坐下；晕倒：趴在桌上。
 * - 闲着：隔一会儿换一件事（喝水 / 摸鱼 / 玩手机）和地方（工位 / 过道里溜达 / 茶水间）。
 * - 问同事：端着 iPad 走到对方椅子旁边，等到回答再走回来；对方头上冒「在回答」。
 * - 问负责人、负责人派活或补充要求：走过去说完再走回来，是一次性的，按消息 id 只演一次；
 *   打开办公室时已有的消息不重演。
 *
 * 走路时每帧直接改角色节点的 `transform`（`bindNode`），其余变化才通知界面重画。
 */
import { LIMB_POSE, moodPose } from "./limbPoses";
import { MOVE_EVENT, type Consult, type MoveEvent } from "./officeActivity";
import {
  ACTOR_MODE,
  BUBBLE,
  LEAD_ACTOR,
  tabletLook,
  workLook,
  type Actor,
  type ActorLook,
  type DirectorInput,
  type DirectorMember,
} from "./officeDirectorTypes";
import { FIGURE_SIZE, LEAD_SEAT, ROOM_FLOOR } from "./officeSceneLayout";
import { OfficeStage } from "./officeStage";
import { besideSeat, LEAD_STAND, LEAD_VISIT, wanderSpot } from "./officeWalk";
import { ROLE_MOOD, SLACK_MOODS } from "./roleMood";

const TALK_MS = 3800;
const ASSIGN_MS = 3500;
const IDLE_PLACES = ["desk", "desk", "wander", "pantry"] as const;
const WANDER_STOPS = 3;
const LEAD_TABLET_OUT = 10;
const LEAD_TABLET_BACK = 20;
const QUEUED_LOOK: ActorLook = { mood: ROLE_MOOD.QUEUED, pose: LIMB_POSE.SEATED_RESTING };

export class OfficeDirector extends OfficeStage {
  private seen = new Set<string>();
  private primed = false;
  private consults: Consult[] = [];
  private leadQueue: MoveEvent[] = [];
  private leadBusy = false;
  private leadTripping = false;

  update(input: DirectorInput) {
    if (this.disposed) return;
    this.syncLead(input.leadBusy);
    const ids = new Set(input.members.map((member) => member.id));
    for (const [id, actor] of this.actors) {
      if (id !== LEAD_ACTOR && !ids.has(id)) {
        actor.gen += 1;
        this.actors.delete(id);
      }
    }
    this.consults = input.consults;
    for (const member of input.members) {
      const actor = this.actors.get(member.id) ?? this.addMember(member);
      const moodChanged = actor.member?.workMood !== member.workMood;
      actor.member = member;
      const intent = this.intentOf(member);
      if (intent !== actor.intent) {
        actor.intent = intent;
        if (!actor.override) void this.runIntent(actor);
      } else if (
        moodChanged &&
        member.mode === ACTOR_MODE.WORKING &&
        actor.seated &&
        !actor.override
      ) {
        this.look(actor, workLook(member.workMood));
      }
    }
    for (const event of input.events) {
      if (this.seen.has(event.id)) continue;
      this.seen.add(event.id);
      if (this.primed) this.handle(event);
    }
    this.primed = true;
    this.emit();
  }

  private syncLead(busy: boolean | null) {
    const lead = this.actors.get(LEAD_ACTOR);
    if (busy === null) {
      if (lead) lead.gen += 1;
      this.actors.delete(LEAD_ACTOR);
      return;
    }
    this.leadBusy = busy;
    if (!lead) {
      this.actors.set(LEAD_ACTOR, {
        id: LEAD_ACTOR,
        size: FIGURE_SIZE.lead,
        ...LEAD_SEAT,
        seated: true,
        look: this.leadLook(),
        gen: 0,
        intent: "",
        override: false,
      });
    } else if (lead.seated && !this.leadTripping) {
      lead.look = this.leadLook();
    }
  }

  private leadLook(): ActorLook {
    return { pose: this.leadBusy ? LIMB_POSE.TYPING : LIMB_POSE.RESTING };
  }

  private addMember(member: DirectorMember): Actor {
    const actor: Actor = {
      id: member.id,
      size: FIGURE_SIZE.seat,
      x: 0,
      y: 0,
      seated: true,
      look: { pose: LIMB_POSE.SEATED_RESTING },
      gen: 0,
      intent: "",
      override: false,
    };
    this.actors.set(member.id, actor);
    return actor;
  }

  private consultPeer(member: DirectorMember): string | undefined {
    if (member.mode !== ACTOR_MODE.WORKING) return undefined;
    return this.consults.find((consult) => consult.asker === member.id)?.peer;
  }

  private intentOf(member: DirectorMember): string {
    if (member.mode === ACTOR_MODE.FAINT) return member.mode;
    const peer = this.consultPeer(member);
    return peer ? `consult:${peer}` : member.mode;
  }

  private async runIntent(actor: Actor) {
    const gen = ++actor.gen;
    const member = actor.member;
    if (!member) return;
    actor.pantry = undefined;
    actor.visiting = undefined;
    actor.bubble = undefined;
    const peer = this.consultPeer(member);
    if (member.mode === ACTOR_MODE.FAINT) {
      this.sit(actor, { mood: ROLE_MOOD.LEFT, pose: LIMB_POSE.FAINT, faint: true });
    } else if (peer) {
      await this.consult(actor, gen, peer);
    } else if (member.mode === ACTOR_MODE.WORKING) {
      if (actor.seated || (await this.goSit(actor, gen, true)))
        this.sit(actor, workLook(member.workMood));
    } else if (member.mode === ACTOR_MODE.QUEUED) {
      if (actor.seated || (await this.goSit(actor, gen, false))) this.sit(actor, QUEUED_LOOK);
    } else {
      await this.idle(actor, gen);
    }
  }

  private async consult(actor: Actor, gen: number, peerId: string) {
    const peer = this.actors.get(peerId);
    if (!peer?.member || !this.walkable(actor) || !this.walkable(peer)) {
      this.sit(actor, { mood: ROLE_MOOD.THINKING, pose: LIMB_POSE.SEATED_RESTING });
      actor.bubble = BUBBLE.ASK;
      actor.visiting = peerId;
      this.emit();
      return;
    }
    const target = besideSeat(peer.member.seatX, peer.member.row);
    if (!(await this.walkTo(actor, gen, target, tabletLook(true)))) return;
    actor.bubble = BUBBLE.ASK;
    actor.visiting = peerId;
    this.look(actor, { ...tabletLook(false), mood: ROLE_MOOD.THINKING });
  }

  private async idle(actor: Actor, gen: number) {
    while (actor.gen === gen && !this.disposed) {
      const mood = this.pick(SLACK_MOODS);
      const holding = { mood, pose: LIMB_POSE.WALK_HOLD };
      const place = this.motion && this.walkable(actor) ? this.pick(IDLE_PLACES) : "desk";
      const spot = place === "pantry" ? this.takePantry(actor) : undefined;
      if (place === "wander") {
        for (let stop = 0; stop < WANDER_STOPS; stop += 1) {
          if (!(await this.walkTo(actor, gen, wanderSpot(this.random), holding))) return;
          this.look(actor, { mood, pose: moodPose(mood) });
          if (!(await this.sleep(actor, gen, 1500 + this.random() * 1500))) return;
        }
      } else if (spot !== undefined) {
        if (!(await this.walkTo(actor, gen, [spot, ROOM_FLOOR], holding))) return;
        this.look(actor, { mood, pose: moodPose(mood) });
        if (!(await this.sleep(actor, gen, 7000 + this.random() * 3000))) return;
        actor.pantry = undefined;
      } else {
        if (!actor.seated && !(await this.goSit(actor, gen, false, mood))) return;
        this.sit(actor, { mood, pose: LIMB_POSE.SEATED_HOLD });
        if (!this.motion) return;
        if (!(await this.sleep(actor, gen, 6000 + this.random() * 3000))) return;
      }
    }
  }

  private handle(event: MoveEvent) {
    const actor = this.actors.get(event.member);
    if (!actor?.member) return;
    if (event.kind === MOVE_EVENT.ASK_LEAD) {
      void this.askLead(actor);
      return;
    }
    this.leadQueue.push(event);
    void this.leadTrips();
  }

  private async askLead(actor: Actor) {
    const gen = ++actor.gen;
    actor.override = true;
    actor.pantry = undefined;
    const lead = this.actors.get(LEAD_ACTOR);
    const walk = lead && this.walkable(actor);
    if (!walk || (await this.walkTo(actor, gen, LEAD_VISIT, tabletLook(true)))) {
      actor.bubble = BUBBLE.ASK;
      actor.visiting = lead ? LEAD_ACTOR : undefined;
      if (walk) this.look(actor, { ...tabletLook(false), mood: ROLE_MOOD.THINKING });
      else this.emit();
      if (await this.sleep(actor, gen, TALK_MS)) {
        actor.bubble = undefined;
        actor.visiting = undefined;
        if (walk) await this.goSit(actor, gen, true);
      }
    }
    if (actor.gen !== gen) return;
    actor.override = false;
    void this.runIntent(actor);
  }

  private async leadTrips() {
    if (this.leadTripping) return;
    this.leadTripping = true;
    while (this.leadQueue.length > 0 && !this.disposed) {
      const event = this.leadQueue.shift()!;
      await this.leadTrip(event);
    }
    this.leadTripping = false;
    const lead = this.actors.get(LEAD_ACTOR);
    if (lead?.seated) this.look(lead, this.leadLook());
  }

  private async leadTrip(event: MoveEvent) {
    const lead = this.actors.get(LEAD_ACTOR);
    const target = this.actors.get(event.member);
    if (!lead || !target?.member) return;
    const gen = ++lead.gen;
    const walk = this.walkable(target);
    if (walk) {
      if (target.member.mode === ACTOR_MODE.IDLE && !target.override) void this.summon(target);
      const spot = besideSeat(target.member.seatX, target.member.row);
      if (!(await this.walkTo(lead, gen, spot, tabletLook(true, LEAD_TABLET_OUT)))) return;
      this.look(lead, { ...tabletLook(false, LEAD_TABLET_OUT), mood: ROLE_MOOD.THINKING });
    }
    lead.bubble = BUBBLE.TASK;
    target.bubble = BUBBLE.OK;
    this.emit();
    const done = await this.sleep(lead, gen, ASSIGN_MS);
    lead.bubble = undefined;
    if (target.bubble === BUBBLE.OK) target.bubble = undefined;
    this.emit();
    if (!done || !walk) return;
    if (await this.walkTo(lead, gen, LEAD_STAND, tabletLook(true, LEAD_TABLET_BACK))) {
      this.sit(lead, this.leadLook(), LEAD_SEAT);
    }
  }

  /** 负责人过来派活：闲着跑开的人先走回座位等着。 */
  private async summon(actor: Actor) {
    const gen = ++actor.gen;
    actor.override = true;
    actor.pantry = undefined;
    if (await this.goSit(actor, gen, false, ROLE_MOOD.QUEUED)) {
      this.sit(actor, QUEUED_LOOK);
      await this.sleep(actor, gen, ASSIGN_MS);
    }
    if (actor.gen !== gen) return;
    actor.override = false;
    void this.runIntent(actor);
  }
}
