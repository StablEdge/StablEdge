import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { MEMBER_STATE } from "./constants";
import { ActorFigure } from "./OfficeActors";
import { Sticky } from "./officeArt";
import type { ActorView } from "./officeDirectorTypes";
import { SCREEN_KIND, type ScreenKind } from "./officeActivity";
import { OfficeScreen } from "./officeScreens";
import {
  DESK_FLOOR,
  DESK_THICKNESS,
  FIGURE_SIZE,
  MONITOR_Y,
  SEAT_STEP,
  SEAT_Y,
  seatedY,
} from "./officeSceneLayout";
import { fitText, textWidth } from "./sceneText";
import { useOfficePaint } from "./studioTheme";
import type { RunMember, TeamRole } from "./types";

/**
 * 一个工位，坐标相对工位左端、第一排的场景画布单位。
 * 桌面和坐垫一样高：坐着的人整个身子露在桌面上，桌下露出一截小腿；
 * 椅子画侧面，有靠背、液压杆、五爪底座和滚轮。名字写在地上的名牌里。
 * 人起身走开时椅子空着，屏幕照样亮着。
 */
const MAX_NOTES = 3;
const NAME_FONT = 11;
const NAME_PAD = 9;
const NAME_MAX_WIDTH = SEAT_STEP - 8;
const WHEELS = [102, 113, 133, 144];
const CHAIR_HUB = 123;
const TOWER_TOP = SEAT_Y + DESK_THICKNESS + 6;
const FIGURE_X = 80;
const SCREEN_BOX = { x: 9, y: MONITOR_Y + 5, width: 52, height: 30 };
const HIT_TOP = SEAT_Y - 92;

export interface SeatedMember {
  member: RunMember;
  role: TeamRole;
}

export function DeskSeat({
  x,
  seat,
  view,
  screen,
  status,
  onOpen,
}: {
  x: number;
  seat: SeatedMember | undefined;
  /** 调度器给的样子；坐在座位上才画人。 */
  view?: ActorView;
  screen: ScreenKind;
  /** 悬停和读屏时说明他在干什么。 */
  status?: string;
  onOpen: (roleId: string) => void;
}) {
  if (!seat) {
    return (
      <g aria-hidden transform={`translate(${x} 0)`}>
        <Monitor screen={SCREEN_KIND.OFF} notes={0} />
      </g>
    );
  }
  return (
    <OccupiedSeat x={x} seat={seat} view={view} screen={screen} status={status} onOpen={onOpen} />
  );
}

function OccupiedSeat({
  x,
  seat: { member, role },
  view,
  screen,
  status,
  onOpen,
}: {
  x: number;
  seat: SeatedMember;
  view?: ActorView;
  screen: ScreenKind;
  status?: string;
  onOpen: (roleId: string) => void;
}) {
  const { t } = useTranslation("pages");
  const { color: c, outline } = useOfficePaint();
  const left = member.state === MEMBER_STATE.DISMISSED;
  const suffix = left
    ? ` · ${t("agentTeam.office.left")}`
    : member.temporary
      ? ` · ${t("agentTeam.state.temporary")}`
      : "";
  const name = `${role.name}${suffix}`;
  const label = fitText(name, NAME_MAX_WIDTH - 2 * NAME_PAD, NAME_FONT);
  const plateWidth = textWidth(label, NAME_FONT) + 2 * NAME_PAD;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpen(member.roleId);
  };

  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={`${role.name} ${status ?? ""}`.trim()}
      onClick={() => onOpen(member.roleId)}
      onKeyDown={onKeyDown}
      transform={`translate(${x} 0)`}
      className="group cursor-pointer outline-none"
    >
      <title>{status ? `${role.name}\n${status}` : role.name}</title>
      <rect x={0} y={HIT_TOP} width={SEAT_STEP} height={150} fill="transparent" />
      <Chair />
      {!left && view?.seated && (
        <ActorFigure
          appearance={role.appearance}
          view={view}
          x={FIGURE_X}
          y={seatedY(FIGURE_SIZE.seat)}
        />
      )}
      <rect
        x={14}
        y={TOWER_TOP}
        width={28}
        height={DESK_FLOOR - TOWER_TOP}
        rx={2}
        fill={c.paper}
        {...outline}
      />
      <path d={`M20 ${TOWER_TOP + 6}H36M20 ${TOWER_TOP + 11}H36`} {...outline} />
      <Monitor screen={left ? SCREEN_KIND.OFF : screen} notes={member.queue.length} />
      <rect x={62} y={SEAT_Y - 6} width={34} height={6} rx={1.5} fill={c.floor} {...outline} />
      {left ? (
        <g transform={`translate(86 ${SEAT_Y - 26})`}>
          <rect width={44} height={26} rx={2} fill={c.box} {...outline} />
          <path d="M0 0L-6 -7M44 0L50 -7M14 9H30" fill="none" {...outline} />
        </g>
      ) : (
        <rect x={46} y={SEAT_Y - 20} width={11} height={20} rx={2} fill={c.cup} {...outline} />
      )}
      <rect
        x={SEAT_STEP / 2 - plateWidth / 2}
        y={DESK_FLOOR + 3}
        width={plateWidth}
        height={18}
        rx={5}
        fill={c.cloud}
        {...outline}
        className="group-hover:stroke-brand-500 group-focus-visible:stroke-brand-500"
      />
      <text
        x={SEAT_STEP / 2}
        y={DESK_FLOOR + 16}
        textAnchor="middle"
        fontSize={NAME_FONT}
        fontWeight={700}
        fill={c.ink}
      >
        {label}
      </text>
    </g>
  );
}

/** 侧面的办公椅：坐垫被桌面挡住，靠背在身后，液压杆和滚轮在桌下。 */
function Chair() {
  const { color: c, outline } = useOfficePaint();
  const line = outline.strokeWidth;
  const back = `M144 ${SEAT_Y + 4}Q150 ${SEAT_Y - 24} 146 ${SEAT_Y - 52}`;
  const base = DESK_FLOOR - 12;
  return (
    <g>
      <path d={back} fill="none" stroke={c.ink} strokeWidth={8 + 2 * line} strokeLinecap="round" />
      <path d={back} fill="none" stroke={c.chair} strokeWidth={8} strokeLinecap="round" />
      <rect x={98} y={SEAT_Y} width={50} height={8} rx={4} fill={c.chair} {...outline} />
      <rect
        x={CHAIR_HUB - 3.5}
        y={SEAT_Y + 8}
        width={7}
        height={base - SEAT_Y - 8}
        rx={2}
        fill={c.metal}
        {...outline}
      />
      <path
        d={`M102 ${base + 6}L${CHAIR_HUB} ${base}L144 ${base + 6}M${CHAIR_HUB} ${base}L113 ${base + 8}M${CHAIR_HUB} ${base}L133 ${base + 8}`}
        fill="none"
        {...outline}
      />
      {WHEELS.map((wheel) => (
        <circle key={wheel} cx={wheel} cy={DESK_FLOOR - 3.5} r={3} fill={c.ink} />
      ))}
    </g>
  );
}

/** 显示器：屏幕按他在做的事换画面；排队的消息贴成便签。 */
function Monitor({ screen, notes }: { screen: ScreenKind; notes: number }) {
  const { color: c, outline } = useOfficePaint();
  return (
    <g>
      <rect x={4} y={MONITOR_Y} width={62} height={40} rx={4} fill={c.monitor} {...outline} />
      <OfficeScreen kind={screen} box={SCREEN_BOX} />
      <path d={`M30 ${MONITOR_Y + 40}V${SEAT_Y - 3}M20 ${SEAT_Y - 3}H50`} {...outline} />
      {Array.from({ length: Math.min(notes, MAX_NOTES) }, (_, index) => (
        <Sticky
          key={index}
          x={58}
          y={MONITOR_Y - 6 + index * 18}
          fill={c.screenQueued}
          tilt={index % 2 === 0 ? 8 : -6}
        />
      ))}
    </g>
  );
}
