/**
 * 手机审批卡详情（bridgeApproval.ts）的类型、上限与拼装工具：字段裁剪、紧凑 JSON、文本差异。
 * 纯函数，不引任何组件或 store。
 */
export type MobileApprovalKind =
  | "shell"
  | "file"
  | "skill_script"
  | "skill_install"
  | "ability_install"
  | "memory"
  | "knowledge"
  | "rule"
  | "conversation"
  | "mcp"
  | "browser"
  | "other";

export type MobileApprovalDiff = {
  add: number;
  del: number;
  /** 统一 diff 风格的行：以 `"+ "` / `"- "` / `"  "` 开头。 */
  preview: string;
  truncated?: true;
};

export type MobileApprovalItem = { name: string; cmd: string; env?: string[]; risk?: string[] };

export type MobileApprovalRisk = { level: "high" | "normal"; codes: string[]; reason?: string };

export type MobileApprovalDetail = {
  kind: MobileApprovalKind;
  action: string;
  target?: string;
  detail?: string;
  diff?: MobileApprovalDiff;
  items?: MobileApprovalItem[];
  risk?: MobileApprovalRisk;
  origin?: { subagent?: string; external_issue?: string };
  scope: "single_call" | "standard";
  /** false：手机只能拒绝（桌面同一张卡也只能拒绝）。 */
  allow: boolean;
  truncated?: true;
};

/** 各类卡片自己算出的部分；公共字段（action / origin / scope / 元数据风险）由 `approvalDetail` 补。 */
export type ApprovalPart = Pick<
  Partial<MobileApprovalDetail>,
  "target" | "detail" | "diff" | "items" | "allow"
> & {
  kind: MobileApprovalKind;
  /** 专用卡自己的标题（如 MCP 工具 title），排在 action_name 之后。 */
  title?: string;
  codes?: string[];
  high?: boolean;
  reason?: string;
  /** 外部任务会话的任务标题；不是外部会话为 null / 缺省。 */
  external?: string | null;
  singleCall?: boolean;
};

/** 各字段上限（UTF-16 码元，与 snapshot 的裁剪口径一致）。 */
export const APPROVAL_LIMITS = {
  ACTION: 60,
  TARGET: 300,
  DETAIL: 1500,
  DIFF_PREVIEW: 1200,
  ITEMS: 5,
  ITEM_NAME: 60,
  ITEM_CMD: 300,
  ITEM_ENV: 8,
  ITEM_ENV_CHARS: 40,
  RISK_CODES: 8,
  RISK_CODE_CHARS: 80,
  RISK_REASON: 300,
  SUBAGENT: 60,
  EXTERNAL_ISSUE: 120,
} as const;

export const RISK_HIGH = "high";

/**
 * 卡片里固定词句的 chat 文案 key：发出前按桌面当前语言翻译（bridgeText 的 `phoneText`），
 * 手机按原文显示。与桌面卡片同文案的直接用桌面的 key。
 */
export const APPROVAL_TEXT_KEY = {
  CROSS_PROJECT: "permission.mobile.crossProject",
  GLOBAL: "permission.conversationCreate.global",
  EXTERNAL_UNKNOWN: "permission.mobile.externalSession",
  LOGIN_SHARING_ON: "permission.mobile.loginSharingOn",
  LOGIN_SHARING_OFF: "permission.mobile.loginSharingOff",
  FILE_COUNT: "changes.files",
} as const;

/** 差异预览里多段改动之间的分隔行（符号，不翻译）。 */
export const HUNK_GAP = "  ⋯";

/** 外部载荷的松散对象。 */
export type Loose = Record<string, unknown>;

export const str = (value: unknown): string => (typeof value === "string" ? value : "");
export const asRecord = (value: unknown): Loose =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : {};
export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** 去掉已单独发送的 `action_name`，其余原样（紧凑 JSON 兜底用）。 */
export function compactInput(input: Loose): Loose {
  const { action_name: _name, ...rest } = input;
  return rest;
}

/** 含空白或引号的参数加引号，免得手机上看不出参数边界。 */
export function quoteArg(arg: string): string {
  return /[\s"']/.test(arg) || arg === "" ? JSON.stringify(arg) : arg;
}

/** 一张卡的拼装状态：任一字段被裁就记下，最后给整卡标 `truncated`。 */
export class Card {
  truncated = false;

  /** 保留换行，超长裁到 `limit`（含省略号）。 */
  text(value: string, limit: number): string {
    const trimmed = value.replace(/\r\n/g, "\n").trim();
    if (trimmed.length <= limit) return trimmed;
    this.truncated = true;
    return `${trimmed.slice(0, limit - 1)}…`;
  }

  /** 单行字段：空白折叠成一个空格。 */
  line(value: string, limit: number): string {
    return this.text(value.replace(/\s+/g, " "), limit);
  }

  list<T>(values: readonly T[], limit: number): T[] {
    if (values.length > limit) this.truncated = true;
    return values.slice(0, limit);
  }

  json(value: unknown, limit: number = APPROVAL_LIMITS.DETAIL): string {
    let text: string;
    try {
      text = JSON.stringify(value) ?? "";
    } catch {
      text = String(value);
    }
    return this.text(text, limit);
  }
}

export function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return body.split("\n");
}

/** 攒差异行，`build` 时裁到预览上限；增删行数按全文算。 */
export class DiffBuilder {
  add = 0;
  del = 0;
  lines: string[] = [];
  /** 载荷声明还有没展示的改动（如知识库 omitted_hunks）。 */
  partial = false;

  push(prefix: "+ " | "- " | "  ", text: string): void {
    for (const line of splitLines(text)) {
      this.lines.push(`${prefix}${line}`);
      if (prefix === "+ ") this.add += 1;
      else if (prefix === "- ") this.del += 1;
    }
  }

  /** 多段改动之间的分隔行。 */
  gap(): void {
    if (this.lines.length > 0) this.lines.push(HUNK_GAP);
  }

  /** 新旧两段：去掉首尾相同的行，剩下的旧行记删、新行记增。 */
  replace(before: string, after: string): void {
    const oldLines = splitLines(before);
    const newLines = splitLines(after);
    let head = 0;
    while (head < oldLines.length && head < newLines.length && oldLines[head] === newLines[head]) {
      head += 1;
    }
    let tail = 0;
    while (
      tail < oldLines.length - head &&
      tail < newLines.length - head &&
      oldLines[oldLines.length - 1 - tail] === newLines[newLines.length - 1 - tail]
    ) {
      tail += 1;
    }
    this.push("- ", oldLines.slice(head, oldLines.length - tail).join("\n"));
    this.push("+ ", newLines.slice(head, newLines.length - tail).join("\n"));
  }

  build(card: Card): MobileApprovalDiff | undefined {
    if (this.lines.length === 0) return undefined;
    let preview = "";
    let truncated = this.partial;
    for (const line of this.lines) {
      const next = preview ? `${preview}\n${line}` : line;
      if (next.length > APPROVAL_LIMITS.DIFF_PREVIEW) {
        truncated = true;
        if (!preview) preview = `${line.slice(0, APPROVAL_LIMITS.DIFF_PREVIEW - 1)}…`;
        break;
      }
      preview = next;
    }
    if (truncated) card.truncated = true;
    return { add: this.add, del: this.del, preview, ...(truncated ? { truncated: true } : {}) };
  }
}

/** text_file 写入：create 的 content、modify 的 old_text/new_text、delete_text、edits[]。 */
export function fileDiff(input: Loose, card: Card): MobileApprovalDiff | undefined {
  const diff = new DiffBuilder();
  const edits = Array.isArray(input.edits) ? input.edits : null;
  if (edits && edits.length > 0) {
    for (const edit of edits) {
      const record = asRecord(edit);
      diff.gap();
      if (typeof record.delete_text === "string") diff.push("- ", record.delete_text);
      else diff.replace(str(record.old_text), str(record.new_text));
    }
  } else if (typeof input.delete_text === "string") {
    diff.push("- ", input.delete_text);
  } else if (typeof input.old_text === "string" || typeof input.new_text === "string") {
    diff.replace(str(input.old_text), str(input.new_text));
  } else if (typeof input.content === "string") {
    diff.push("+ ", input.content);
  }
  return diff.build(card);
}

/** 统一 diff 文本（规则提议）→ 预览行；跳过 `---` / `+++` 头，`@@` 行换成分隔行。 */
export function unifiedDiff(text: string, card: Card): MobileApprovalDiff | undefined {
  const diff = new DiffBuilder();
  for (const line of splitLines(text)) {
    if (line.startsWith("--- ") || line.startsWith("+++ ")) continue;
    if (line.startsWith("@@")) {
      diff.gap();
      continue;
    }
    if (line.startsWith("+")) diff.push("+ ", line.slice(1));
    else if (line.startsWith("-")) diff.push("- ", line.slice(1));
    else if (line.startsWith(" ")) diff.push("  ", line.slice(1));
  }
  return diff.build(card);
}
