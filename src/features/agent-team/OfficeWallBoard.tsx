import type { KeyboardEvent, MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TeamTask } from "../../generated/commands";
import { BOARD_COLUMN, BOARD_COLUMNS } from "./constants";
import { WALL_BOARD } from "./officeSceneLayout";
import { columnOf } from "./officeTasks";
import { prefersReducedMotion } from "./roleMood";
import { useOfficePaint } from "./studioTheme";

/**
 * 墙上的任务看板：和看板页同样三栏，一张卡一张便签，颜色是成员自己的颜色。
 * 进行中闪小白点，待验收挂问号，验收成功打勾，中断变红色虚线加感叹号。
 * 一栏最多贴六张（验收成功留最近的），数字是真实张数。点便签直接看那张卡，点别处打开看板。
 */
const PAD = 8;
const COLUMN_WIDTH = (WALL_BOARD.width - 2 * PAD) / BOARD_COLUMNS.length;
const CARD = { width: 34, height: 24, dx: 37, dy: 29, top: 27, left: 5 };
const PER_ROW = 2;
const MAX_CARDS = 6;
const HEADER = { y: 7, height: 14, font: 9.5 };
const HINT_FONT = 8.5;
const MARK_LINE = 1.5;

function tiltOf(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ((hash % 3) - 1) * 3;
}

export function OfficeWallBoard({
  tasks,
  colorOf,
  onOpen,
}: {
  tasks: TeamTask[];
  colorOf: (memberId: string) => string;
  /** 不给（示例对话没有看板页）就只画不点。 */
  onOpen?: (taskId?: string) => void;
}) {
  const { t } = useTranslation("pages");
  const { color: c, outline } = useOfficePaint();
  const { x, y, width, height } = WALL_BOARD;
  const headers = {
    [BOARD_COLUMN.TODO]: c.paper,
    [BOARD_COLUMN.REVIEW]: c.screenQueued,
    [BOARD_COLUMN.ACCEPTED]: c.progress,
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpen?.();
  };
  const interactive = onOpen
    ? {
        role: "button",
        tabIndex: 0,
        "aria-label": t("agentTeam.board.wallOpen"),
        onClick: () => onOpen(),
        onKeyDown,
        className: "group cursor-pointer outline-none",
      }
    : { "aria-hidden": true };
  return (
    <g {...interactive}>
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={4}
        fill={c.cloud}
        {...outline}
        className="group-hover:stroke-brand-500 group-focus-visible:stroke-brand-500"
      />
      {[1, 2].map((index) => (
        <path
          key={index}
          d={`M${x + PAD + COLUMN_WIDTH * index} ${y + PAD}V${y + height - PAD}`}
          stroke={c.paper}
          strokeWidth={2}
        />
      ))}
      {BOARD_COLUMNS.map((column, index) => {
        const left = x + PAD + COLUMN_WIDTH * index;
        const all = tasks.filter((task) => columnOf(task.status) === column);
        const shown =
          column === BOARD_COLUMN.ACCEPTED
            ? [...all].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CARDS)
            : all.slice(0, MAX_CARDS);
        return (
          <g key={column}>
            <rect
              x={left + 3}
              y={y + HEADER.y}
              width={COLUMN_WIDTH - 6}
              height={HEADER.height}
              rx={3}
              fill={headers[column]}
            />
            <text x={left + 8} y={y + 18} fontSize={HEADER.font} fontWeight={700} fill={c.ink}>
              {t(`agentTeam.board.column.${column}`)}
            </text>
            <text
              x={left + COLUMN_WIDTH - 8}
              y={y + 18}
              textAnchor="end"
              fontSize={HEADER.font}
              fontWeight={700}
              fill={c.ink}
            >
              {all.length}
            </text>
            {shown.map((task, slot) => (
              <WallSticky
                key={task.id}
                task={task}
                fill={colorOf(task.memberId)}
                x={left + CARD.left + (slot % PER_ROW) * CARD.dx}
                y={y + CARD.top + Math.floor(slot / PER_ROW) * CARD.dy}
                onOpen={onOpen}
              />
            ))}
          </g>
        );
      })}
      <rect
        x={x + 14}
        y={y + height}
        width={width - 28}
        height={6}
        rx={2}
        fill={c.metal}
        {...outline}
      />
      <text
        x={x + width - PAD}
        y={y + height - 6}
        textAnchor="end"
        fontSize={HINT_FONT}
        fill={c.metal}
      >
        {t("agentTeam.board.wallHint")}
      </text>
    </g>
  );
}

function WallSticky({
  task,
  fill,
  x,
  y,
  onOpen,
}: {
  task: TeamTask;
  fill: string;
  x: number;
  y: number;
  onOpen?: (taskId: string) => void;
}) {
  const { color: c } = useOfficePaint();
  const motion = !prefersReducedMotion();
  const broken = task.status === "interrupted";
  const markX = CARD.width - 4;
  const open = (event: MouseEvent) => {
    event.stopPropagation();
    onOpen?.(task.id);
  };
  const mark = { stroke: c.ink, strokeWidth: MARK_LINE } as const;
  return (
    <g transform={`translate(${x} ${y})`} onClick={open}>
      <title>{task.title}</title>
      <g transform={`rotate(${tiltOf(task.id)} ${CARD.width / 2} ${CARD.height / 2})`}>
        <rect
          width={CARD.width}
          height={CARD.height}
          rx={2}
          fill={fill}
          stroke={broken ? c.red : c.ink}
          strokeWidth={2}
          strokeDasharray={broken ? "4 2" : undefined}
        />
        <rect
          x={4}
          y={6}
          width={CARD.width - 14}
          height={3}
          rx={1.5}
          fill={c.cloud}
          opacity={0.9}
        />
        <rect
          x={4}
          y={12}
          width={CARD.width - 18}
          height={3}
          rx={1.5}
          fill={c.cloud}
          opacity={0.7}
        />
        {task.status === "running" && (
          <circle
            cx={CARD.width - 5}
            cy={5}
            r={2.6}
            fill={c.cloud}
            stroke={c.ink}
            strokeWidth={1.2}
          >
            {motion && (
              <animate
                attributeName="opacity"
                values="1;0.2;1"
                dur="1.2s"
                repeatCount="indefinite"
              />
            )}
          </circle>
        )}
        {task.status === "review" && (
          <>
            <circle cx={markX} cy={4} r={5} fill={c.screenQueued} {...mark} />
            <text x={markX} y={7} textAnchor="middle" fontSize={7} fontWeight={800} fill={c.ink}>
              ?
            </text>
          </>
        )}
        {task.status === "accepted" && (
          <>
            <circle cx={markX} cy={4} r={5.5} fill={c.progress} {...mark} />
            <path
              d={`M${markX - 2.5} 4l1.8 1.8l3.2 -3.4`}
              fill="none"
              stroke={c.cloud}
              strokeWidth={1.6}
              strokeLinecap="round"
            />
          </>
        )}
        {broken && (
          <>
            <circle cx={markX} cy={4} r={5.5} fill={c.red} {...mark} />
            <text
              x={markX}
              y={7.2}
              textAnchor="middle"
              fontSize={8}
              fontWeight={800}
              fill={c.cloud}
            >
              !
            </text>
          </>
        )}
      </g>
    </g>
  );
}
