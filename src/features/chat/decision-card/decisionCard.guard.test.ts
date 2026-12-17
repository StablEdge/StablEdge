import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 门禁：「待你确认」卡必须走 DecisionCard 外壳（统一卡片方案 §2(b)，用户 11-17 要求）。
 *
 * 怎么认出一张「待你确认」卡：源码里渲染了「不自动过期」开关 `<CardTimeoutToggle`，
 * 或者手写了审批卡那种底栏 `border-t px-4 py-2.5`。这样的文件必须从 decision-card 引入并渲染
 * `DecisionCard`。
 *
 * `PENDING_MIGRATION` 是 S0 落地时还没迁的卡，按迁移步骤逐步删掉：
 * - 只许删不许加。新卡直接走外壳，不能往名单里塞；
 * - 某张卡迁完后还留在名单里，本测试也会失败，提示把它删掉；
 * - `PENDING_MIGRATION_CEILING` 跟着名单往下调，不能往上调。
 */
const SOURCE_ROOT = resolve("src");
const SHELL_DIR = "features/chat/decision-card/";
/** 开关组件本身由外壳渲染，不算一张卡。 */
const TOGGLE_FILE = "components/Chat/chatCards/CardTimeoutToggle.tsx";

const CARD_MARKERS = [/<CardTimeoutToggle\b/, /border-t px-4 py-2\.5/] as const;
/** 只引入浮层、状态表不算：必须真的引入并渲染 `DecisionCard`。 */
const SHELL_IMPORT =
  /import\s*\{[^}]*\bDecisionCard\b[^}]*\}\s*from\s*["'][^"']*decision-card(?:\/DecisionCard)?["']/;
const SHELL_RENDER = /<DecisionCard\b/;

const PENDING_MIGRATION: readonly string[] = [
  // S1 审批家族已迁完（通用确认、MCP、安装、安装无效、定时）
  // S3 提问家族已迁完（AskQuestionCard、账号密码、密钥、两种授权、插件接入）
];
const PENDING_MIGRATION_CEILING = 0;

/**
 * 已迁到外壳的卡：必须一直引入并渲染 `DecisionCard`，防止以后退回手写。
 * 只增不减；每一步迁完就把文件补进来（S1/S2 审批家族、S6 中断 / 模型失败 / 插件续跑）。
 */
const MIGRATED_TO_SHELL: readonly string[] = [
  // S1 审批家族
  "components/Chat/chatCards/ToolPermissionCard.tsx",
  "features/abilities/mcp/chat/McpApprovalCard.tsx",
  "features/abilities/install-approval/InstallApprovalCard.tsx",
  "features/abilities/install-approval/InstallPayloadInvalidCard.tsx",
  "features/thread-schedule/ScheduleConfirmCard.tsx",
  // S2 审批家族拆出的通用确认卡
  "components/Chat/chatCards/GenericApprovalCard.tsx",
  // S3 提问家族
  "components/Chat/chatCards/AskQuestionCard.tsx",
  "components/Chat/chatCards/AskCredentialCard.tsx",
  "components/Chat/chatCards/AskSecretEnvCard.tsx",
  "components/Chat/chatCards/GrantCardView.tsx",
  "components/Chat/chatCards/AskPluginActivationCard.tsx",
  // S6 第二批（只借外壳，不进注册表）
  "components/Chat/chatCards/HarnessInterruptedCard.tsx",
  "components/Chat/chatCards/CompactCard.tsx",
  "features/plugin-control/PluginResumeCard.tsx",
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!entry.isFile() || !/\.tsx$/.test(entry.name) || /\.test\.tsx$/.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

function rel(file: string): string {
  return relative(SOURCE_ROOT, file).replaceAll("\\", "/");
}

function isDecisionCard(source: string): boolean {
  return CARD_MARKERS.some((marker) => marker.test(source));
}

function bypassesShell(path: string): boolean {
  const source = readFileSync(resolve(SOURCE_ROOT, path), "utf8");
  return isDecisionCard(source) && !(SHELL_IMPORT.test(source) && SHELL_RENDER.test(source));
}

function offenders(): string[] {
  return sourceFiles(SOURCE_ROOT)
    .map(rel)
    .filter((path) => !path.startsWith(SHELL_DIR) && path !== TOGGLE_FILE)
    .filter(bypassesShell);
}

/**
 * 下面两条要同步扫整个 src：单跑约 0.2 秒，全量跑又碰上 cargo test 时实测 8 秒，
 * 超过 vitest 默认的 5 秒。这里只放宽时间，断言不变。
 */
const SCAN_TIMEOUT_MS = 30_000;

describe("待你确认卡必须走 DecisionCard 外壳", () => {
  it(
    "新卡不走外壳就不通过",
    () => {
      const pending = new Set(PENDING_MIGRATION);
      const fresh = offenders().filter((path) => !pending.has(path));
      expect(
        fresh,
        "这些文件渲染了「不自动过期」开关或手写了审批底栏，却没用 decision-card 的外壳；请改用 DecisionCard",
      ).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  it("待迁名单只减不增", () => {
    expect(new Set(PENDING_MIGRATION).size).toBe(PENDING_MIGRATION.length);
    expect(PENDING_MIGRATION.length).toBeLessThanOrEqual(PENDING_MIGRATION_CEILING);
  });

  it("已迁完或已删除的卡要从待迁名单里拿掉", () => {
    const stale = PENDING_MIGRATION.filter(
      (path) => !existsSync(resolve(SOURCE_ROOT, path)) || !bypassesShell(path),
    );
    expect(stale, "这些文件已走外壳或已不存在，请从 PENDING_MIGRATION 删掉并下调上限").toEqual([]);
  });

  it("已迁外壳的卡不能退回手写", () => {
    const reverted = MIGRATED_TO_SHELL.filter((path) => {
      if (!existsSync(resolve(SOURCE_ROOT, path))) return true;
      const source = readFileSync(resolve(SOURCE_ROOT, path), "utf8");
      return !(SHELL_IMPORT.test(source) && SHELL_RENDER.test(source));
    });
    expect(reverted, "这些卡已迁到外壳，必须继续引入并渲染 DecisionCard").toEqual([]);
  });

  it(
    "外壳以外不再出现手写的审批底栏",
    () => {
      const handWritten = sourceFiles(SOURCE_ROOT)
        .map(rel)
        .filter((path) => !path.startsWith(SHELL_DIR))
        .filter((path) => CARD_MARKERS[1].test(readFileSync(resolve(SOURCE_ROOT, path), "utf8")));
      const pending = new Set(PENDING_MIGRATION);
      expect(handWritten.filter((path) => !pending.has(path))).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );
});
