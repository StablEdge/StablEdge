/**
 * 主题图标包装层的渲染开销测量（方案 2.10 第 6 点）。`npm run perf:theme-icons` 运行，不进
 * `npm test`：计时随机器负载波动，只打印对比表、不做断言门禁。
 *
 * 两个最密的图标场景各 1000 行：对话历史列表（每行 3 个图标位）、文件树（每行 1 个图标位 +
 * 1 个按名字换的图标）。三种写法对比：
 *   - lucide：直接用 lucide-react 组件（包装层之前的基线）；
 *   - themed-none：走包装层 / SlotIcon，没有任何主题图标（日常默认情况）；
 *   - themed-all：走包装层，所有图标名和图标位都换成 mask。
 * 每种量首次挂载（performance.now 包住同步提交 + React Profiler actualDuration），包装层两种
 * 再量已挂载时整表换上 / 清空主题图标的重画耗时。jsdom 下没有真实布局和绘制，数值只用于
 * 三种写法之间的相对比较。
 */
import { Profiler, type ProfilerOnRenderCallback, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import * as Lucide from "lucide-react";
import { describe, expect, it } from "vitest";
import { THEMED_ICON_CLASS } from "./constants";
import { clearThemeIcons, setThemeIcons, type ThemeIconTableInput } from "./iconRegistry";
import { ICON_SLOT, THEMEABLE_ICON_SLOTS } from "./iconSlots";
import { FileText, THEMEABLE_ICON_NAMES } from "./registered";
import { SlotIcon } from "./SlotIcon";

const ROWS = 1000;
const ROUNDS = 7;
const WARMUP_ROUNDS = 2;
const ICON_SIZE = 14;
const PERCENTILE_95 = 0.95;
const MS_DIGITS = 2;
const MASK_URL_PREFIX = "blob:perf/icon/";
const ROW_INDEXES = Array.from({ length: ROWS }, (_, i) => i);

type Variant = "lucide" | "themed-none" | "themed-all";
const VARIANTS: readonly Variant[] = ["lucide", "themed-none", "themed-all"];

type RowProps = { index: number; variant: Variant };

type Scenario = {
  name: string;
  iconsPerRow: number;
  Row: (props: RowProps) => ReactNode;
};

function maskTable(): ThemeIconTableInput {
  const source = (key: string) => ({ kind: "mask" as const, url: `${MASK_URL_PREFIX}${key}` });
  return {
    byName: Object.fromEntries(THEMEABLE_ICON_NAMES.map((name) => [name, source(name)])),
    bySlot: Object.fromEntries(THEMEABLE_ICON_SLOTS.map((slot) => [slot, source(slot)])),
  };
}

function HistoryRow({ index, variant }: RowProps) {
  const raw = variant === "lucide";
  return (
    <div>
      {raw ? (
        <Lucide.Split size={ICON_SIZE} />
      ) : (
        <SlotIcon slot={ICON_SLOT.SIDEBAR_THREAD_FORK} size={ICON_SIZE} />
      )}
      <span>{index}</span>
      {raw ? (
        <Lucide.Pin size={ICON_SIZE} />
      ) : (
        <SlotIcon slot={ICON_SLOT.SIDEBAR_PINNED} size={ICON_SIZE} />
      )}
      {raw ? (
        <Lucide.MoreHorizontal size={ICON_SIZE} />
      ) : (
        <SlotIcon slot={ICON_SLOT.SIDEBAR_THREAD_MORE} size={ICON_SIZE} />
      )}
    </div>
  );
}

function FileTreeRow({ index, variant }: RowProps) {
  const raw = variant === "lucide";
  return (
    <div>
      {raw ? (
        <Lucide.ChevronRight size={ICON_SIZE} />
      ) : (
        <SlotIcon slot={ICON_SLOT.FILE_TREE_COLLAPSED} size={ICON_SIZE} />
      )}
      {raw ? <Lucide.FileText size={ICON_SIZE} /> : <FileText size={ICON_SIZE} />}
      <span>{index}</span>
    </div>
  );
}

const SCENARIOS: readonly Scenario[] = [
  { name: "history-list", iconsPerRow: 3, Row: HistoryRow },
  { name: "file-tree", iconsPerRow: 2, Row: FileTreeRow },
];

function median(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function p95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(PERCENTILE_95 * sorted.length) - 1)];
}

function ms(value: number): number {
  return Number(value.toFixed(MS_DIGITS));
}

type RoundResult = { mount: number; profiler: number; switchOn: number; switchOff: number };

function timed(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

function runRound(scenario: Scenario, variant: Variant, table: ThemeIconTableInput): RoundResult {
  if (variant === "themed-all") setThemeIcons(table);
  else clearThemeIcons();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let profiler = 0;
  const onRender: ProfilerOnRenderCallback = (_id, _phase, actualDuration) => {
    profiler += actualDuration;
  };
  const Row = scenario.Row;
  const tree = (
    <Profiler id={scenario.name} onRender={onRender}>
      {ROW_INDEXES.map((i) => (
        <Row key={i} index={i} variant={variant} />
      ))}
    </Profiler>
  );
  const mount = timed(() => flushSync(() => root.render(tree)));
  const mountProfiler = profiler;
  const iconCount = host.querySelectorAll(`svg, .${THEMED_ICON_CLASS.BASE}`).length;
  expect(iconCount).toBe(ROWS * scenario.iconsPerRow);
  let switchOn = 0;
  let switchOff = 0;
  if (variant !== "lucide") {
    clearThemeIcons();
    flushSync(() => undefined);
    switchOn = timed(() => flushSync(() => setThemeIcons(table)));
    switchOff = timed(() => flushSync(() => clearThemeIcons()));
  }
  flushSync(() => root.unmount());
  host.remove();
  return { mount, profiler: mountProfiler, switchOn, switchOff };
}

describe("主题图标渲染开销（1000 行）", () => {
  it("lucide / themed-none / themed-all 三种写法对比", () => {
    const table = maskTable();
    const report: Record<string, number | string>[] = [];
    for (const scenario of SCENARIOS) {
      for (const variant of VARIANTS) {
        const rounds: RoundResult[] = [];
        for (let i = 0; i < WARMUP_ROUNDS + ROUNDS; i += 1) {
          const result = runRound(scenario, variant, table);
          if (i >= WARMUP_ROUNDS) rounds.push(result);
        }
        const pick = (key: keyof RoundResult) => rounds.map((r) => r[key]);
        report.push({
          scenario: scenario.name,
          variant,
          mountMedianMs: ms(median(pick("mount"))),
          mountP95Ms: ms(p95(pick("mount"))),
          profilerMedianMs: ms(median(pick("profiler"))),
          switchOnMedianMs: variant === "lucide" ? "-" : ms(median(pick("switchOn"))),
          switchOffMedianMs: variant === "lucide" ? "-" : ms(median(pick("switchOff"))),
        });
      }
    }
    clearThemeIcons();
    console.table(report);
  });
});
