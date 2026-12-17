/**
 * 同事转发 / 派任务接进来的任务，描述只在显示时整理（B4），不改已存的数据。
 *
 * 宿主把「来源链接 + 发起人 id + 引用原文」拼成一段字存进描述（`issues/intake/decide.rs`
 * `plain_description`、`collab/share/intake.rs` `task_text`），原样显示会露出 `stabledge://share/…`，
 * 「怎样算完成 / 截止 / 相关链接」又和验收标准、截止、关联各重复一遍。这里：
 *
 * - 去掉开头的来源链接行和发起人行（来源在「关联」里有可点的「在消息中打开」）；
 * - 去掉每行前面的引用符号；
 * - 「怎样算完成」已写进验收标准、「截止」已写进截止时就不再显示；「相关链接」里已在关联显示的去掉；
 * - 和标题一样的段、重复的段去掉。
 *
 * 开头不是转发深链的描述（手写的、GitHub 等其他来源的）原样返回。
 */
import { TEAM_SHARE } from "../../../flavor/teamShare";

/** 与宿主 `src-tauri/src/collab/share/constants.rs` 的 `INTAKE_TASK_*` 同值（`shareDescription.test.ts` 对照）。 */
export const INTAKE_TASK_DONE_LABEL = "怎样算完成：";
export const INTAKE_TASK_DUE_LABEL = "截止：";
export const INTAKE_TASK_LINKS_LABEL = "相关链接：";

const QUOTE_PREFIX = "> ";
const QUOTE_BARE = ">";
const LINE_BREAK = "\n";
const SECTION_BREAK = "\n\n";
const SECTION_SPLIT = /\n{2,}/;
const WHITESPACE = /\s/;

export interface ShareDescriptionContext {
  title: string;
  acceptance: string;
  dueAt: number | null;
  /** 「关联」里已经显示的链接地址。 */
  linkValues: readonly string[];
}

/** 描述是不是宿主按「来源链接 + 发起人 + 引用原文」拼出来的。 */
export function isShareDescription(description: string): boolean {
  return description.startsWith(TEAM_SHARE.deeplinkPrefix);
}

/** 第二行是发起人 id：非空、不是引用行、中间没有空白。 */
function isActorLine(line: string | undefined): boolean {
  if (line === undefined) return false;
  const text = line.trim();
  return text.length > 0 && !text.startsWith(QUOTE_BARE) && !WHITESPACE.test(text);
}

function unquote(line: string): string {
  if (line.startsWith(QUOTE_PREFIX)) return line.slice(QUOTE_PREFIX.length);
  return line === QUOTE_BARE ? "" : line;
}

/** 「相关链接」段：已在关联里显示的那几条去掉；一条不剩就整段不要。 */
function linksSection(section: string, linkValues: readonly string[]): string | null {
  const [label, ...bullets] = section.split(LINE_BREAK);
  const shown = linkValues.filter((value) => value.length > 0);
  const kept = bullets.filter((bullet) => {
    const text = bullet.trim();
    return text.length > 0 && !shown.some((value) => text.endsWith(value));
  });
  return kept.length > 0 ? [label, ...kept].join(LINE_BREAK) : null;
}

function keepSection(section: string, context: ShareDescriptionContext): string | null {
  if (!section || section === context.title.trim()) return null;
  if (section.startsWith(INTAKE_TASK_DONE_LABEL)) return context.acceptance.trim() ? null : section;
  if (section.startsWith(INTAKE_TASK_DUE_LABEL) && !section.includes(LINE_BREAK)) {
    return context.dueAt === null ? section : null;
  }
  if (section.startsWith(INTAKE_TASK_LINKS_LABEL)) return linksSection(section, context.linkValues);
  return section;
}

/** 整理后的描述；整理完没有内容时为空串（详情就不显示「描述」一节）。 */
export function tidyShareDescription(
  description: string,
  context: ShareDescriptionContext,
): string {
  if (!isShareDescription(description)) return description;
  const lines = description.split(LINE_BREAK);
  let text = lines
    .slice(isActorLine(lines[1]) ? 2 : 1)
    .map(unquote)
    .join(LINE_BREAK);
  // 完成标准里自己带空行时按段拆不干净，先把整段原文去掉。
  const acceptance = context.acceptance.trim();
  if (acceptance) text = text.split(`${INTAKE_TASK_DONE_LABEL}${acceptance}`).join("");
  const kept: string[] = [];
  for (const raw of text.split(SECTION_SPLIT)) {
    const section = keepSection(raw.trim(), context);
    if (section && !kept.includes(section)) kept.push(section);
  }
  return kept.join(SECTION_BREAK);
}
