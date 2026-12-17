/**
 * 按 hunk 的 diff 模型：把「git HEAD 基线」与「当前内容」切成若干**修改块**
 * （hunk），每个 hunk 可被单独确认（固化到 HEAD）。
 *
 * 与 `gitDiff.ts`（只产出行号槽标记）分工不同：这里需要同时知道每个 hunk 在
 * **基线**与**当前**两侧的行范围，才能算出「基线 + 仅此 hunk」的全文下发后端提交。
 *
 * 行尾保真：对比按归一化（去 CR/LF）行内容进行，规避 CRLF/LF 差异产生伪 diff；
 * 但拼装「应用某 hunk 后的全文」时按**保留行尾**的分段拼接，避免确认单个 hunk
 * 反而改写整文件行尾（git 会把整文件标记为改动）。
 */
import { GIT_GUTTER_MAX_DIFF_LINES } from "./constants";

export interface DiffHunk {
  /** 渲染稳定键（同一基线/内容下稳定）。 */
  id: string;
  /** 基线侧起始行索引（0-based）。 */
  baseStart: number;
  /** 基线侧被替换/删除的行数。 */
  baseCount: number;
  /** 当前侧起始行索引（0-based）。 */
  curStart: number;
  /** 当前侧新增/替换的行数。 */
  curCount: number;
  /** 当前侧用于滚动定位的 1-based 起始行。 */
  startLine: number;
  /** 当前侧用于滚动定位的 1-based 结束行。 */
  endLine: number;
  /** 该 hunk 是否含「净删除」（基线行多于当前行 / 纯删除）。 */
  hasDeletion: boolean;
}

/** 按内容行（去行尾）切分，用于 diff 比较；与 `splitKeepEol` 行数一一对应。 */
function splitNorm(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/**
 * 保留行尾切分：每段含其行尾（`\n` / `\r\n` / `\r`），末段可能无行尾。
 * 结果长度与 [`splitNorm`] 一致（同一文本同样的行边界）。
 */
export function splitKeepEol(text: string): string[] {
  const out: string[] = [];
  let line = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") {
      out.push(`${line}\n`);
      line = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") {
        out.push(`${line}\r\n`);
        i++;
      } else {
        out.push(`${line}\r`);
      }
      line = "";
    } else {
      line += ch;
    }
  }
  out.push(line);
  return out;
}

type Kind = "eq" | "del" | "ins";

/** 经典 LCS 回溯，产出按合并顺序的操作序列（eq / del=消费 a / ins=消费 b）。 */
function lcsKinds(a: string[], b: string[]): Kind[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  const ops: Kind[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push("eq");
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push("del");
      i++;
    } else {
      ops.push("ins");
      j++;
    }
  }
  while (i < n) {
    ops.push("del");
    i++;
  }
  while (j < m) {
    ops.push("ins");
    j++;
  }
  return ops;
}

/**
 * 计算 `baseline → current` 的 hunk 列表。无差异返回空数组；差异中段任一侧超过
 * 安全上限（`GIT_GUTTER_MAX_DIFF_LINES`）也返回空数组（极端重写不做逐行切块）。
 */
export function computeHunks(baseline: string, current: string): DiffHunk[] {
  const a = splitNorm(baseline);
  const b = splitNorm(current);

  // 去公共前缀。
  let start = 0;
  const minLen = Math.min(a.length, b.length);
  while (start < minLen && a[start] === b[start]) start++;

  // 去公共后缀。
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }

  const aMid = a.slice(start, aEnd);
  const bMid = b.slice(start, bEnd);
  if (aMid.length === 0 && bMid.length === 0) return [];
  if (aMid.length > GIT_GUTTER_MAX_DIFF_LINES || bMid.length > GIT_GUTTER_MAX_DIFF_LINES) {
    return [];
  }

  const ops = lcsKinds(aMid, bMid);
  const hunks: DiffHunk[] = [];
  let ai = start;
  let bi = start;
  let cur: { baseStart: number; baseCount: number; curStart: number; curCount: number } | null =
    null;

  const flush = () => {
    if (!cur) return;
    const hasDeletion = cur.baseCount > cur.curCount;
    const startLine = cur.curCount > 0 ? cur.curStart + 1 : Math.max(1, cur.curStart);
    const endLine = cur.curCount > 0 ? cur.curStart + cur.curCount : startLine;
    hunks.push({
      id: `${cur.baseStart}:${cur.baseCount}:${cur.curStart}:${cur.curCount}`,
      baseStart: cur.baseStart,
      baseCount: cur.baseCount,
      curStart: cur.curStart,
      curCount: cur.curCount,
      startLine,
      endLine,
      hasDeletion,
    });
    cur = null;
  };

  for (const op of ops) {
    if (op === "eq") {
      flush();
      ai++;
      bi++;
    } else {
      if (!cur) cur = { baseStart: ai, baseCount: 0, curStart: bi, curCount: 0 };
      if (op === "del") {
        cur.baseCount++;
        ai++;
      } else {
        cur.curCount++;
        bi++;
      }
    }
  }
  flush();
  return hunks;
}

/**
 * 拼装「基线 + 仅应用 `hunk`」的全文：基线整体保留，仅把该 hunk 的基线区间换成
 * 当前侧对应行。按保留行尾的分段拼接，未改区域沿用基线行尾。
 *
 * 用于「确认该 hunk」：把结果作为该文件新的 HEAD 内容提交。
 */
export function applyHunk(baseline: string, current: string, hunk: DiffHunk): string {
  const aSeg = splitKeepEol(baseline);
  const bSeg = splitKeepEol(current);
  const before = aSeg.slice(0, hunk.baseStart);
  const replacement = bSeg.slice(hunk.curStart, hunk.curStart + hunk.curCount);
  const after = aSeg.slice(hunk.baseStart + hunk.baseCount);
  return [...before, ...replacement, ...after].join("");
}

/**
 * 拼装「当前内容里仅撤销 `hunk`」的全文：当前内容整体保留，仅把该 hunk 的当前区间
 * 换回基线对应行；其它 hunk 的改动保留。按保留行尾分段拼接（行尾保真）。
 *
 * 用于「取消该 hunk」：把结果写回编辑器并保存，只还原这一块改动。
 */
export function revertHunk(baseline: string, current: string, hunk: DiffHunk): string {
  const aSeg = splitKeepEol(baseline);
  const bSeg = splitKeepEol(current);
  const before = bSeg.slice(0, hunk.curStart);
  const restored = aSeg.slice(hunk.baseStart, hunk.baseStart + hunk.baseCount);
  const after = bSeg.slice(hunk.curStart + hunk.curCount);
  return [...before, ...restored, ...after].join("");
}

/** hunk 的增删行计数（绿增 / 红删），供确认条与悬浮操作摘要展示。 */
export function hunkStats(hunk: DiffHunk): { added: number; removed: number } {
  return { added: hunk.curCount, removed: hunk.baseCount };
}

/** 该 hunk 在当前内容里的新行文本（用于卡片/确认条的小型预览）。 */
export function hunkCurrentLines(current: string, hunk: DiffHunk): string[] {
  const b = splitNorm(current);
  return b.slice(hunk.curStart, hunk.curStart + hunk.curCount);
}

/** 该 hunk 在基线里的旧行文本（删除/被替换的内容）。 */
export function hunkBaselineLines(baseline: string, hunk: DiffHunk): string[] {
  const a = splitNorm(baseline);
  return a.slice(hunk.baseStart, hunk.baseStart + hunk.baseCount);
}
