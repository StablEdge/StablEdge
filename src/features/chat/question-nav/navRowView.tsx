/**
 * 虚拟窗口里的一行按行型分派到对应组件。不包一层组件：各行组件自己 memo，窗口内的行
 * 在当前项变化时只有新旧两行（或所在组行）的 props 变了。
 */
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { QuestionNavGroupRow } from "./QuestionNavGroupRow";
import { QuestionNavRow, type QuestionNavRowCallbacks } from "./QuestionNavRow";
import { QuestionNavSwitchRow } from "./QuestionNavSwitchRow";
import { NAV_ROW_KIND, type NavRow } from "./navRows";

/** 分隔行的三段文案（新模型名、读屏名、悬停提示）。 */
export interface NavSwitchText {
  to: string;
  label: string;
  tip: string;
}

export interface NavRowViewContext {
  questions: readonly UserQuestionAnchor[];
  activeIdx: number;
  labelOf: (idx: number) => string;
  switchText: (idx: number) => NavSwitchText | null;
  callbacks: QuestionNavRowCallbacks;
  /** 来信方对话 id → 实时标题（useNavThreadTitles）；没有的 id 即对话不在列表里。 */
  threadTitles: ReadonlyMap<string, string>;
  toggleGroup: (groupId: string, expanded: boolean) => void;
}

export function renderNavRow(row: NavRow, ctx: NavRowViewContext) {
  const { callbacks, activeIdx } = ctx;
  if (row.kind === NAV_ROW_KIND.GROUP) {
    const { run, expanded } = row;
    return (
      <QuestionNavGroupRow
        key={row.key}
        groupId={run.id}
        count={run.last - run.first + 1}
        tone={run.tone}
        expanded={expanded}
        active={!expanded && activeIdx >= run.first && activeIdx <= run.last}
        onToggle={ctx.toggleGroup}
        onHover={callbacks.onHover}
      />
    );
  }
  if (row.kind === NAV_ROW_KIND.SWITCH) {
    const text = ctx.switchText(row.idx);
    if (!text) return null;
    return (
      <QuestionNavSwitchRow
        key={row.key}
        idx={row.idx}
        switchTo={text.to}
        switchLabel={text.label}
        switchTip={text.tip}
        onJumpSwitch={callbacks.onJumpSwitch}
        onHover={callbacks.onHover}
      />
    );
  }
  const question = ctx.questions[row.idx];
  const fromId = question.peerFromThreadId;
  return (
    <QuestionNavRow
      key={row.key}
      question={question}
      label={ctx.labelOf(row.idx)}
      active={row.idx === activeIdx}
      idx={row.idx}
      liveTitle={fromId ? ctx.threadTitles.get(fromId) : undefined}
      onJump={callbacks.onJump}
      onHover={callbacks.onHover}
      onMenu={callbacks.onMenu}
    />
  );
}
