import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TeamTask } from "../../generated/commands";
import { MEMBER_STATE } from "./constants";
import { DeskSeat, type SeatedMember } from "./DeskSeat";
import { FloorActors, type ActorCast } from "./OfficeActors";
import { officeActivity, SCREEN_KIND, type OfficeActivity } from "./officeActivity";
import { SceneChip } from "./officeArt";
import {
  ACTOR_MODE,
  LEAD_ACTOR,
  type ActorMode,
  type ActorView,
  type DirectorInput,
} from "./officeDirectorTypes";
import { Pantry } from "./officePantry";
import { ExitDoor, LeadOffice } from "./officeRooms";
import {
  DESK_FLOOR,
  DESK_ROW_STEP,
  DESK_THICKNESS,
  EXIT_ROOM,
  LEAD_ROOM,
  PANTRY_ROOM,
  POD_WIDTH,
  POD_X,
  SCENE_WIDTH,
  SEAT_STEP,
  SEAT_Y,
  SEATS_PER_TABLE,
  sceneHeight,
  seatOf,
  TABLES_PER_ROW,
  tableCount,
} from "./officeSceneLayout";
import { OfficeStairs } from "./officeStairs";
import { OfficeWallBoard } from "./OfficeWallBoard";
import { DeskRowFurniture, OfficeStructure, WallWindows } from "./officeWall";
import { colorById } from "./roleAppearance";
import { memberMood, ROLE_MOOD, type RoleMood } from "./roleMood";
import { textWidth } from "./sceneText";
import { useOfficePaint } from "./studioTheme";
import type { RunMember, TeamConversation, TeamRole } from "./types";
import { useOfficeDirector } from "./useOfficeDirector";

/**
 * 办公室场景：一整张扁平插画，宽 1000 的画布随办公室栏等比缩放，全场景一个线宽。
 * 最上面一排是负责人办公室、出口和茶水间；下面是开放工位区，一组工位三个人、一排两组，
 * 人多了往下加一排，两层之间走楼梯。墙上的任务看板贴着这一轮的卡片。
 * 人怎么走动见 `officeDirector`，屏幕和晕倒见 `officeActivity`；
 * 被开除的抱着纸箱站在出口，工位上留着纸箱和名牌，留给下一个人用。
 */
const CHIP_Y = 40;
const NOTE_Y = 66;
const CHIP_INSET = 18;
const EMPTY_HINT_Y = 440;
const EMPTY_HINT_PAD = 16;
const NO_TASKS: TeamTask[] = [];

function modeOf(member: RunMember, activity: OfficeActivity): ActorMode {
  if (activity.members[member.roleId]?.fainted) return ACTOR_MODE.FAINT;
  if (member.state === MEMBER_STATE.WORKING) return ACTOR_MODE.WORKING;
  return member.queue.length > 0 ? ACTOR_MODE.QUEUED : ACTOR_MODE.IDLE;
}

export function OfficeScene({
  conversation,
  lead,
  roleById,
  onOpenMember,
  tasks = NO_TASKS,
  streaming = false,
  onOpenBoard,
}: {
  conversation: TeamConversation;
  lead: TeamRole | undefined;
  roleById: Map<string, TeamRole>;
  onOpenMember: (roleId: string) => void;
  /** 这一轮的任务卡片，贴在墙上的看板里。 */
  tasks?: TeamTask[];
  streaming?: boolean;
  /** 点墙上的看板（或其中一张便签）；示例对话没有。 */
  onOpenBoard?: (taskId?: string) => void;
}) {
  const { t } = useTranslation("pages");
  const seats: SeatedMember[] = conversation.members.flatMap((member) => {
    const role = roleById.get(member.roleId);
    return role ? [{ member, role }] : [];
  });
  const activity = useMemo(
    () => officeActivity(conversation, tasks, streaming),
    [conversation, tasks, streaming],
  );
  const input: DirectorInput = {
    members: seats.flatMap(({ member }, index) => {
      if (member.state === MEMBER_STATE.DISMISSED) return [];
      const { row, x } = seatOf(index);
      return [
        {
          id: member.roleId,
          seatX: x,
          row,
          mode: modeOf(member, activity),
          workMood: memberMood(member),
        },
      ];
    }),
    leadBusy: lead ? Boolean(conversation.leadActivity) : null,
    consults: activity.consults,
    events: activity.events,
  };
  const { director, snapshot } = useOfficeDirector(input);
  const cast: ActorCast = {
    appearanceOf: (id) => (id === LEAD_ACTOR ? lead?.appearance : roleById.get(id)?.appearance),
    nameOf: (id) => (id === LEAD_ACTOR ? (lead?.name ?? "") : (roleById.get(id)?.name ?? id)),
    crowned: (id) => id === LEAD_ACTOR,
  };
  const views = Object.values(snapshot);
  const inPantry = views.filter((view) => view.inPantry);
  const fishTaken = inPantry.filter((view) => view.look.mood === ROLE_MOOD.FISH).length;
  const departed = seats.filter(({ member }) => member.state === MEMBER_STATE.DISMISSED);
  const statusOf = useSeatStatus(activity);
  const tables = Array.from({ length: tableCount(seats.length) }, (_, index) =>
    seats.slice(index * SEATS_PER_TABLE, (index + 1) * SEATS_PER_TABLE),
  );
  const rows = Array.from({ length: Math.ceil(tables.length / TABLES_PER_ROW) }, (_, index) =>
    tables.slice(index * TABLES_PER_ROW, (index + 1) * TABLES_PER_ROW),
  );
  const height = sceneHeight(seats.length);
  const leadLabel = `${t("agentTeam.office.leadRoom")}${lead ? ` · ${lead.name}` : ""}`;
  const emptyHint = t("agentTeam.office.desksEmpty");
  const emptyHintWidth = textWidth(emptyHint, 12) + EMPTY_HINT_PAD;
  const colorOf = (memberId: string) => colorById(roleById.get(memberId)?.appearance.color ?? "");

  return (
    <div
      role="group"
      aria-label={t("agentTeam.office.scene")}
      className="overflow-hidden rounded-xl border border-line"
    >
      <svg
        viewBox={`0 0 ${SCENE_WIDTH} ${height}`}
        fontFamily="inherit"
        className="block h-auto w-full"
      >
        <OfficeStructure rows={rows.length} />
        <LeadOffice
          appearance={lead?.appearance}
          view={snapshot[LEAD_ACTOR]}
          screen={activity.leadScreen}
        />
        <ExitDoor departed={departed.map(({ role }) => role.appearance)} />
        <Pantry fishTaken={fishTaken} />
        <WallWindows />
        <OfficeStairs />
        <OfficeWallBoard tasks={tasks} colorOf={colorOf} onOpen={onOpenBoard} />
        {rows.map((row, rowIndex) => (
          <g key={rowIndex} transform={`translate(0 ${rowIndex * DESK_ROW_STEP})`}>
            {rowIndex === 0 && <DeskRowFurniture />}
            {row.map((table, index) => (
              <DeskPod
                key={index}
                x={POD_X[index]}
                seats={table}
                views={snapshot}
                activity={activity}
                statusOf={statusOf}
                onOpen={onOpenMember}
              />
            ))}
          </g>
        ))}
        <FloorActors snapshot={snapshot} director={director} cast={cast} onOpen={onOpenMember} />

        <SceneChip
          x={LEAD_ROOM.x + CHIP_INSET}
          y={CHIP_Y}
          text={leadLabel}
          maxWidth={LEAD_ROOM.width - 2 * CHIP_INSET}
        />
        {lead && (
          <SceneChip
            x={LEAD_ROOM.x + CHIP_INSET}
            y={NOTE_Y}
            text={conversation.leadActivity ?? t("agentTeam.office.leadIdle")}
            maxWidth={210}
          />
        )}
        <SceneChip
          x={EXIT_ROOM.x - 8}
          y={CHIP_Y}
          text={`${t("agentTeam.office.left")} · ${departed.length}`}
          maxWidth={EXIT_ROOM.width + 16}
        />
        <SceneChip
          x={PANTRY_ROOM.x + CHIP_INSET}
          y={CHIP_Y}
          text={`${t("agentTeam.office.pantry")} · ${inPantry.length}`}
          maxWidth={PANTRY_ROOM.width - 2 * CHIP_INSET}
        />
        {seats.length === 0 && (
          <SceneChip
            x={POD_X[0] + POD_WIDTH / 2 - emptyHintWidth / 2}
            y={EMPTY_HINT_Y}
            text={emptyHint}
            maxWidth={POD_WIDTH}
          />
        )}
      </svg>
    </div>
  );
}

/** 悬停工位时说明他在干什么：干活写当前任务，闲着写在喝水 / 玩手机 / 摸鱼。 */
function useSeatStatus(activity: OfficeActivity) {
  const { t } = useTranslation("pages");
  const slack: Partial<Record<RoleMood, string>> = {
    [ROLE_MOOD.DRINK]: t("agentTeam.office.slackDrink"),
    [ROLE_MOOD.PHONE]: t("agentTeam.office.slackPhone"),
    [ROLE_MOOD.FISH]: t("agentTeam.office.slackFish"),
  };
  return (member: RunMember, view: ActorView | undefined): string | undefined => {
    if (member.state === MEMBER_STATE.DISMISSED) return t("agentTeam.office.leftDesk");
    if (activity.members[member.roleId]?.fainted) return t("agentTeam.office.fainted");
    if (member.state === MEMBER_STATE.WORKING) return member.activity;
    if (member.queue.length > 0) {
      return t("agentTeam.office.waiting", { count: member.queue.length });
    }
    return view?.look.mood ? slack[view.look.mood] : undefined;
  };
}

/** 一组三个工位共用一张细桌面，两头各一条桌腿。 */
function DeskPod({
  x,
  seats,
  views,
  activity,
  statusOf,
  onOpen,
}: {
  x: number;
  seats: SeatedMember[];
  views: Readonly<Record<string, ActorView>>;
  activity: OfficeActivity;
  statusOf: (member: RunMember, view: ActorView | undefined) => string | undefined;
  onOpen: (roleId: string) => void;
}) {
  const { color: c, outline } = useOfficePaint();
  const legTop = SEAT_Y + DESK_THICKNESS;
  return (
    <g>
      {Array.from({ length: SEATS_PER_TABLE }, (_, index) => {
        const seat = seats[index];
        const view = seat && views[seat.member.roleId];
        return (
          <DeskSeat
            key={seat?.member.roleId ?? `empty-${index}`}
            x={x + index * SEAT_STEP}
            seat={seat}
            view={view}
            screen={
              seat
                ? (activity.members[seat.member.roleId]?.screen ?? SCREEN_KIND.OFF)
                : SCREEN_KIND.OFF
            }
            status={seat && statusOf(seat.member, view)}
            onOpen={onOpen}
          />
        );
      })}
      <g aria-hidden pointerEvents="none">
        <rect
          x={x}
          y={SEAT_Y}
          width={POD_WIDTH}
          height={DESK_THICKNESS}
          fill={c.desk}
          {...outline}
        />
        {[x + 4, x + POD_WIDTH - 11].map((legX) => (
          <rect
            key={legX}
            x={legX}
            y={legTop}
            width={7}
            height={DESK_FLOOR - legTop}
            fill={c.desk}
            {...outline}
          />
        ))}
      </g>
    </g>
  );
}
