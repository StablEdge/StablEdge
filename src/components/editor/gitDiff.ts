/**
 * 编辑器行号槽 git diff 的纯逐行对比逻辑（无 React / Monaco / Zustand 依赖，可单测）。
 *
 * 把「git HEAD 基线内容」与「当前编辑内容」按行对比，产出三类行号槽标记：
 * - `added`：新增行（基线无对应行）→ 绿；
 * - `modified`：相对基线被改写的行（替换块）→ 同样标绿（改动即绿，不用蓝）；
 * - `deleted`：发生「净删除」（旧行多于新行 / 纯删除）的位置 → 红，呈现为该行上沿红线。
 *
 * 颜色语义：改动一律绿（added 与 modified 同色），仅在确有基线行被移除时补红。
 *
 * 算法：先裁掉公共前缀 / 后缀（典型小改动后中段极小），仅对差异中段做 LCS；
 * 中段过大（见 `GIT_GUTTER_MAX_DIFF_LINES`）则跳过，避免 O(n·m) 爆炸。
 */
import { GIT_GUTTER_MAX_DIFF_LINES } from "./constants";

/** 行号槽标记集合（行号均为 1-based 的「当前内容」行号）。 */
export interface GutterMarks {
  added: number[];
  modified: number[];
  deleted: number[];
}

const EMPTY: GutterMarks = { added: [], modified: [], deleted: [] };

/** 归一化行尾后按行切分（CRLF/CR → LF）。 */
function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

type Op = { kind: "eq" | "ins"; bIndex: number } | { kind: "del" };

/** 对差异中段做 LCS 回溯，产出按 b（当前内容）顺序排列的操作序列。 */
function lcsOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const idx = i * width + j;
      if (a[i] === b[j]) {
        dp[idx] = dp[(i + 1) * width + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * width + j];
        const right = dp[i * width + (j + 1)];
        dp[idx] = down >= right ? down : right;
      }
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: "eq", bIndex: j });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ kind: "del" });
      i++;
    } else {
      ops.push({ kind: "ins", bIndex: j });
      j++;
    }
  }
  while (i < n) {
    ops.push({ kind: "del" });
    i++;
  }
  while (j < m) {
    ops.push({ kind: "ins", bIndex: j });
    j++;
  }
  return ops;
}

/**
 * 计算行号槽标记。`baseline` 为空 / 无意义时由调用方决定是否调用（通常
 * `found = false` 不调用）。
 */
export function computeGutterMarks(baseline: string, current: string): GutterMarks {
  // 空基线（新建未跟踪文件）：当前每一行都视作新增（全绿），与 VS Code 一致。
  if (baseline === "") {
    if (current === "") return EMPTY;
    const lines = splitLines(current);
    return { added: lines.map((_, i) => i + 1), modified: [], deleted: [] };
  }

  const a = splitLines(baseline);
  const b = splitLines(current);
  const bLen = b.length;

  // 公共前缀。
  let start = 0;
  const minLen = Math.min(a.length, bLen);
  while (start < minLen && a[start] === b[start]) start++;

  // 公共后缀（不与前缀重叠）。
  let aEnd = a.length;
  let bEnd = bLen;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }

  const aMid = a.slice(start, aEnd);
  const bMid = b.slice(start, bEnd);
  if (aMid.length === 0 && bMid.length === 0) return EMPTY;
  // 极端规模：跳过逐行对比，不画行号槽（安全网）。
  if (aMid.length > GIT_GUTTER_MAX_DIFF_LINES || bMid.length > GIT_GUTTER_MAX_DIFF_LINES) {
    return EMPTY;
  }

  const added: number[] = [];
  const modified: number[] = [];
  const deleted: number[] = [];

  const ops = lcsOps(aMid, bMid);
  // bLine：最近一条已"经过"的当前行（1-based）；0 表示尚未经过任何行。
  let bLine = start; // 前缀的最后一行（1-based 即 start；0 表示无前缀）。
  let insRegion: number[] = [];
  let delRegion = 0;

  const flush = () => {
    if (insRegion.length > 0 && delRegion > 0) {
      // 替换块：改写的行标绿；若旧行多于新行（净删除），在末行补一个红删除标记。
      modified.push(...insRegion);
      if (delRegion > insRegion.length) {
        deleted.push(insRegion[insRegion.length - 1]);
      }
    } else if (insRegion.length > 0) {
      added.push(...insRegion);
    } else if (delRegion > 0) {
      // 纯删除：标在删除位置对应的当前行（删除点下方的行；末尾删除标在最后一行）。
      const marker = bLine < bLen ? bLine + 1 : bLen;
      deleted.push(Math.max(1, marker));
    }
    insRegion = [];
    delRegion = 0;
  };

  for (const op of ops) {
    if (op.kind === "eq") {
      flush();
      bLine = start + op.bIndex + 1;
    } else if (op.kind === "ins") {
      const line = start + op.bIndex + 1;
      insRegion.push(line);
      bLine = line;
    } else {
      delRegion++;
    }
  }
  flush();

  return { added, modified, deleted };
}
