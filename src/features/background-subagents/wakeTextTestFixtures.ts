/**
 * 唤醒送达正文的跨端契约样本（只给测试用）。
 *
 * 英文样本照 sidecar `python/app/agent/nodes/background_inbox.py` 的格式化逻辑逐字构造：
 * - 标记与说明：`SUBAGENT_HEADER` / `TASK_HEADER` / `QUESTION_HEADER`（31-42 行）；
 * - 收尾：`QUESTION_FOOTER`（43-46 行）、`RESULTS_FOOTER`（48-51 行）、`NO_CONCLUSION`（47 行）；
 * - 状态词：`_STATUS_LABELS`（24-29 行）；用时：`_elapsed_label`（54-57 行）；
 * - 标题行：`_format_finished`（84-94 行）`### {name} "{title}" · {status} · took {m:ss}\nworker_id: {id}\n\n{answer}`，
 *   `format_subagent_questions`（65-72 行）`### {name} "{title}" asks\nworker_id: {id}\n\n{answer}`；
 * - 段间与结论 / 提问两节之间都用 `"\n\n".join`（`format_background_results`，75-81 行）。
 * 只有子代理时用 `SUBAGENT_HEADER`，混有终端 / sleep 等待时用 `TASK_HEADER`（86 行），
 * 与 `python/app/tools/test_terminal_background.py:112`（`startswith(TASK_HEADER)`）、
 * `python/app/tools/test_delegate_background.py:274`（`[Background subagent results]`）、
 * `python/app/tools/test_delegate_dialog.py:129`（`QUESTION_HEADER`）的断言一致。
 * sleep 的段名、标题见 `python/app/tools/test_sleep_tool.py:121`（`"sleep", "看部署"`），
 * 正文见 `sleep_background.format_wake`。
 *
 * 中文样本是 5831152d9 之前 sidecar 的旧格式（旧对话落库数据），与 `subagentWakeText.test.ts` 的样本同形。
 * 宿主 `src-tauri/src/commands/storage/thread_user_source_tests.rs` 用同样两份正文做断言，改这里要同步改那边。
 */

/** 与 sidecar 同值的英文头尾全文（逐字）。 */
export const EN_SUBAGENT_HEADER =
  "[Background subagent results] Below are the conclusions of subagents you sent to the background " +
  "(delivered by the system, not a new user message):";
export const EN_TASK_HEADER =
  "[Background task results] Below are the results of subagents / terminal waits you put in the background " +
  "(delivered by the system, not a new user message):";
export const EN_QUESTION_HEADER =
  "[Subagent question] A subagent you sent to the background has paused and is waiting for your answer " +
  "(delivered by the system, not a new user message):";
export const EN_QUESTION_FOOTER =
  "After answering, continue your own work. " +
  "When the user needs to decide, ask the user first, then reply the user's answer to it.";
export const EN_RESULTS_FOOTER =
  "Continue with these conclusions: keep going on unfinished work; " +
  "when everything is done, give the user one consolidated answer.";
export const EN_NO_CONCLUSION = "(no conclusion produced)";

/** 只有子代理：done + stopped by the user（无结论时的占位正文）。 */
export const EN_SUBAGENT_WAKE = [
  EN_SUBAGENT_HEADER,
  '### researcher "Price check for A" · done · took 2:40\nworker_id: w1\n\nBasic $9/mo\n\nTeam $15',
  `### operator "Fix README" · stopped by the user · took 0:12\nworker_id: w2\n\n${EN_NO_CONCLUSION}`,
  EN_RESULTS_FOOTER,
].join("\n\n");

/** 混有终端 / sleep 等待：failed、timed out、sleep 的 done，以及跨行标题的子代理。 */
export const EN_TASK_WAKE = [
  EN_TASK_HEADER,
  '### terminal "npm test" · failed · took 0:05\nworker_id: call-1\n\nshell_id=sh-1 · 退出码 1',
  '### terminal "等待构建" · timed out · took 60:02\nworker_id: call-2\n\nshell_id=sh-2 · 命令还在运行',
  '### sleep "看部署" · done · took 20:00\nworker_id: call-3\n\n这是本对话的 Agent 在 10:00 挂的 sleep，预定 20 分钟，现已到点。\n原因：看部署\n现在继续做原计划的事。',
  '### builder "first line\nsecond line" · done · took 10:38\nworker_id: w4\n\ndone it',
  EN_RESULTS_FOOTER,
].join("\n\n");

/** ask_main 提问单独成一轮。 */
export const EN_QUESTION_WAKE = [
  EN_QUESTION_HEADER,
  '### operator "Restyle panel" asks\nworker_id: w9\n\n保留旧接口吗？\nA. 保留\nB. 替换',
  EN_QUESTION_FOOTER,
].join("\n\n");

/** 结论在前、提问在后合成一条（`format_background_results`）。 */
export const EN_COMBINED_WAKE = `${EN_SUBAGENT_WAKE}\n\n${EN_QUESTION_WAKE}`;

/** 旧中文格式（5831152d9 之前）。 */
export const ZH_SUBAGENT_WAKE = [
  "【后台子代理结论送达】以下是你之前派到后台的子代理的结论（系统送达，不是用户的新消息）：",
  "### researcher「调研 A 的定价」· 完成 · 用时 2:40\nworker_id: w1\n\n基础版 $9/月",
  "### operator「改 README」· 已被用户中止 · 用时 0:12\nworker_id: w2\n\n（没有产出结论）",
  "请结合这些结论继续：还在做的事接着做；全部完成时给用户一个整合后的答复。",
].join("\n\n");

/** 契约断言：每份样本第一个条目解析出的字段（宿主只取第一个条目）。 */
export interface WakeContractCase {
  label: string;
  text: string;
  name: string;
  title: string;
  status: string;
  elapsed: string;
  workerId: string;
}

export const WAKE_CONTRACT_CASES: WakeContractCase[] = [
  {
    label: "en subagent results",
    text: EN_SUBAGENT_WAKE,
    name: "researcher",
    title: "Price check for A",
    status: "done",
    elapsed: "2:40",
    workerId: "w1",
  },
  {
    label: "en task results",
    text: EN_TASK_WAKE,
    name: "terminal",
    title: "npm test",
    status: "error",
    elapsed: "0:05",
    workerId: "call-1",
  },
  {
    label: "en question",
    text: EN_QUESTION_WAKE,
    name: "operator",
    title: "Restyle panel",
    status: "question",
    elapsed: "",
    workerId: "w9",
  },
  {
    label: "zh legacy subagent results",
    text: ZH_SUBAGENT_WAKE,
    name: "researcher",
    title: "调研 A 的定价",
    status: "done",
    elapsed: "2:40",
    workerId: "w1",
  },
];
