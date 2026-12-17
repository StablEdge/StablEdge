/**
 * 回写来源（Q175-D4）命令的过渡封装。
 *
 * 宿主源头已加 `issue_writeback_*` 命令与 `IssueWritebackView` / `IssueWritebackAttention`
 * （`src-tauri/src/issues/intake/writeback_view.rs`），但 `src/generated/commands.ts` 要等维护者跑
 * `codegen:commands` 才有类型；生成的 `SideEffectState` 也还没有 `draft` / `skipped`。在那之前结果按
 * `unknown` 收下、用类型守卫缩窄；codegen 之后改成 `R<"issueWriteback*">` 并删掉这里的手写接口。
 */
import type { IntakeSource, SideEffectReceipt } from "../generated/commands";
import { BUILTIN_INTAKE_SOURCES, PLATFORM_SPECS } from "../generated/platformSpec";
import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** 与 Rust `SideEffectState`（含 D4 新增的 draft / skipped）逐字一致。 */
export const WRITEBACK_STATES = [
  "draft",
  "pending",
  "claimed",
  "sent",
  "failed",
  "skipped",
] as const;
export type WritebackState = (typeof WRITEBACK_STATES)[number];

/**
 * 回写视图里认的来源：宿主 `IntakeSource` 的固定变体加规格表里的外部平台（0.4.7 P1，
 * `External(SourceId)` 序列化成表里的 id）。都从生成的 `platformSpec.ts` 取，不在这里手抄。
 */
export const WRITEBACK_SOURCES: readonly IntakeSource[] = [
  ...BUILTIN_INTAKE_SOURCES,
  ...PLATFORM_SPECS.filter((row) => row.external).map((row) => row.id),
];

/** 与 Rust `IssueWritebackView`（camelCase）逐字一致。 */
export interface IssueWritebackView {
  issueId: string;
  source: IntakeSource | null;
  sourceLink: string | null;
  target: string | null;
  supported: boolean;
  identity: string | null;
  effectId: string | null;
  state: WritebackState | null;
  body: string | null;
  attempts: number;
  lastError: string | null;
  updatedAt: number | null;
  maxChars: number;
  receipts: SideEffectReceipt[];
}

export interface IssueWritebackAttention {
  issueId: string;
  state: WritebackState;
}

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null;
const isOptString = (value: unknown) => value === null || typeof value === "string";
const isOptNumber = (value: unknown) => value === null || typeof value === "number";

export const isWritebackState = (value: unknown): value is WritebackState =>
  WRITEBACK_STATES.some((state) => state === value);

const isSource = (value: unknown): value is IntakeSource =>
  WRITEBACK_SOURCES.some((source) => source === value);

function isReceipt(value: unknown): value is SideEffectReceipt {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.effectId === "string" &&
    typeof value.at === "number" &&
    typeof value.outcome === "string" &&
    typeof value.attempt === "number" &&
    typeof value.detail === "string"
  );
}

export function isIssueWritebackView(value: unknown): value is IssueWritebackView {
  if (!isRecord(value)) return false;
  return (
    typeof value.issueId === "string" &&
    (value.source === null || isSource(value.source)) &&
    isOptString(value.sourceLink) &&
    isOptString(value.target) &&
    typeof value.supported === "boolean" &&
    isOptString(value.identity) &&
    isOptString(value.effectId) &&
    (value.state === null || isWritebackState(value.state)) &&
    isOptString(value.body) &&
    typeof value.attempts === "number" &&
    isOptString(value.lastError) &&
    isOptNumber(value.updatedAt) &&
    typeof value.maxChars === "number" &&
    Array.isArray(value.receipts) &&
    value.receipts.every(isReceipt)
  );
}

export function isIssueWritebackAttention(value: unknown): value is IssueWritebackAttention {
  return isRecord(value) && typeof value.issueId === "string" && isWritebackState(value.state);
}

/** 宿主回来的形状对不上时按 `null` 处理（界面不显示回写块，不抛错）。 */
function asView(raw: unknown): IssueWritebackView | null {
  return isIssueWritebackView(raw) ? raw : null;
}

export async function getIssueWriteback(issueId: string): Promise<IssueWritebackView | null> {
  return asView(await invokeCommand<unknown>(CMD.ISSUE_WRITEBACK_GET, { issueId }));
}

export async function listWritebackAttention(): Promise<IssueWritebackAttention[]> {
  const raw = await invokeCommand<unknown>(CMD.ISSUE_WRITEBACK_ATTENTION);
  return Array.isArray(raw) ? raw.filter(isIssueWritebackAttention) : [];
}

export async function openWriteback(issueId: string): Promise<IssueWritebackView | null> {
  const scopeToken = requireAccountScopeToken();
  return asView(await invokeCommand<unknown>(CMD.ISSUE_WRITEBACK_OPEN, { issueId, scopeToken }));
}

export async function sendWriteback(
  effectId: string,
  body: string,
): Promise<IssueWritebackView | null> {
  const scopeToken = requireAccountScopeToken();
  return asView(
    await invokeCommand<unknown>(CMD.ISSUE_WRITEBACK_SEND, { effectId, body, scopeToken }),
  );
}

export async function skipWriteback(effectId: string): Promise<IssueWritebackView | null> {
  const scopeToken = requireAccountScopeToken();
  return asView(await invokeCommand<unknown>(CMD.ISSUE_WRITEBACK_SKIP, { effectId, scopeToken }));
}

export async function retryWriteback(effectId: string): Promise<IssueWritebackView | null> {
  const scopeToken = requireAccountScopeToken();
  return asView(await invokeCommand<unknown>(CMD.ISSUE_WRITEBACK_RETRY, { effectId, scopeToken }));
}
