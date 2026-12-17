import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { DocxRevision } from "../../../../generated/commands";
import { useDocxHistory, type DocxHistorySessionLike } from "../../history/useDocxHistory";
import { updateDocxParagraph, type DocxModel } from "../../model/docxModel";
import { docxEditPolicy, docxIntentAllowed, type DocxEditPolicy } from "../../model/docxProtection";
import {
  applyRangeEdit,
  checkRangeEdit,
  type DocxRangeEditFail,
  type DocxRangeEditOptions,
} from "../../model/docxRangeEdit";
import { diffBaseOf } from "../../model/docxRangeSave";
import { replaceAllDocxMatches, replaceDocxMatch } from "../../model/docxReplace";
import type { DocxFindReplacing } from "../../model/docxReplaceTypes";
import { applyTrackedParagraphEdit, LOCAL_REVISION_PREFIX } from "../../model/docxTrackedEdit";
import type {
  DocxRangeEditOutcome,
  DocxRangeEditRefusal,
  DocxSelectionEditing,
} from "../../selection/docxSelectionEditTypes";
import { DOCX_RANGE_EDIT_ERROR, type DocxRange } from "../../selection/docxSelectionTypes";
import type { DocxReviewEditing } from "./docxReviewContext";
import type { DocxReviewIntent } from "./docxReviewActions";
import { anchoredParagraphIdsOf, paragraphHasReviewMarks } from "./docxReviewModel";
import { useDocxProtectedCopy } from "./useDocxProtectedCopy";
import { DOCX_REVIEW_NOTICE_TONE, useDocxReviewActions } from "./useDocxReviewActions";
import { useDocxRevisionAuthor } from "./useDocxRevisionAuthor";

/** 段落当前文字；没有这个段落返回 null。 */
function paragraphTextOf(model: DocxModel, paragraphId: string): string | null {
  const block = model.blocks.find((item) => item.kind === "paragraph" && item.id === paragraphId);
  return block?.kind === "paragraph" ? block.text : null;
}

/** 页面上的修订 → 汇总项：按 w:id + 种类，所在段落能对上时再按段落收窄（w:id 个别生成器会重复）。 */
export function findRevisionOnPage(
  revisions: readonly DocxRevision[] | null | undefined,
  revisionId: string,
  kind: string | null,
  paragraphId: string | null,
): DocxRevision | undefined {
  if (revisionId.startsWith(LOCAL_REVISION_PREFIX)) return undefined;
  const matches = (revisions ?? []).filter(
    (item) => item.id === revisionId && (kind === null || item.kind === kind),
  );
  const inParagraph = matches.find(
    (item) => paragraphId !== null && (item.paragraphId ?? item.blockId) === paragraphId,
  );
  return inParagraph ?? matches[0];
}

/** 文档还没加载完：不能改（右键菜单的剪切、粘贴要置灰）。 */
const NOT_READY: DocxRangeEditFail = {
  ok: false,
  code: DOCX_RANGE_EDIT_ERROR.NOT_READY,
  blockIds: [],
};

/**
 * 跨段编辑的选项：口径与 DocxReviewProvider.isParagraphLocked 一致（修订模式开时都能改）。
 * readOnly 取自文档编辑保护（docxEditPolicy）；保存时 worker 还有同口径的兜底（OFFICE_DOC_PROTECTED）。
 * revisionMode 是生效值：只允许修订的文档已强制打开。
 */
function rangeOptionsOf(
  model: DocxModel,
  revisionMode: boolean,
  author: string,
  policy: DocxEditPolicy,
): DocxRangeEditOptions {
  const readOnly = !policy.editText;
  if (revisionMode) return { tracked: { author }, readOnly, isLocked: () => false };
  const anchored = anchoredParagraphIdsOf(model.comments);
  return {
    tracked: null,
    readOnly,
    isLocked: (block) => paragraphHasReviewMarks(block, anchored),
  };
}

/**
 * 编辑交互的总装：修订模式开关、修订人、立即写入操作、统一撤销栈，以及段落编辑提交
 * （修订模式下写成 ins / del；每次有变化的提交入撤销栈）。
 * 修订模式只是本编辑器的界面状态，不写进文档设置（不改 w:trackRevisions）。
 * 文档编辑保护（inspect protection → docxEditPolicy）在这里统一生效：正文编辑、跨段替换、立即写入操作。
 */
export function useDocxReviewEditing(
  path: string,
  session: DocxHistorySessionLike,
  inspect: (dataUrl: string, hint?: DocxModel | null) => Promise<DocxModel>,
  revisions: readonly DocxRevision[] | null | undefined,
) {
  const { t } = useTranslation("editor");
  const [chosenRevisionMode, setRevisionMode] = useState(false);
  const { author, defaultAuthor, setAuthor } = useDocxRevisionAuthor();
  const protection = session.model?.protection;
  const policy = useMemo(() => docxEditPolicy(protection), [protection]);
  const revisionMode = chosenRevisionMode || policy.forceTracked;
  const actions = useDocxReviewActions(path, session, inspect);
  const { run: runAction, setNotice } = actions;
  // 保护不允许的立即写入（工具栏、气泡、修订浮层都走这里）：不写盘，工具栏提示。
  const run = useCallback(
    async (intent: DocxReviewIntent) => {
      if (docxIntentAllowed(policy, intent.kind)) return runAction(intent);
      setNotice({ tone: DOCX_REVIEW_NOTICE_TONE.ERROR, text: t("office.docx.protection.blocked") });
      return false;
    },
    [policy, runAction, setNotice, t],
  );
  const protectedCopy = useDocxProtectedCopy(path, setNotice);
  const history = useDocxHistory(path, session, actions);
  const originalRef = useRef(session.original);
  originalRef.current = session.original;
  const modelRef = useRef(session.model);
  modelRef.current = session.model;
  const { setModel } = session;
  const { recordText } = history;
  const busy = actions.busy || session.saving;

  const revisionOf = useCallback(
    (revisionId: string, kind: string | null, paragraphId: string | null) =>
      findRevisionOnPage(revisions, revisionId, kind, paragraphId),
    [revisions],
  );

  const editing = useMemo<DocxReviewEditing>(
    () => ({ revisionMode, busy, author, revisionOf, run, policy, protectedCopy }),
    [revisionMode, busy, author, revisionOf, run, policy, protectedCopy],
  );

  // 文字没变的提交（只是进出编辑）不动 model、不入栈，免得撤销时先退一次空步。
  const onParagraphChange = useCallback(
    (paragraphId: string, text: string) => {
      const prev = modelRef.current;
      if (!prev || !policy.editText) return;
      const current = paragraphTextOf(prev, paragraphId);
      if (current === null || current === text) return;
      const original = originalRef.current;
      // 做过跨段替换后，修订对比的基准是最后一次替换后的模型（磁盘版里可能没有这一段）。
      const next =
        revisionMode && original
          ? applyTrackedParagraphEdit(prev, diffBaseOf(prev, original), paragraphId, text, author)
          : updateDocxParagraph(prev, paragraphId, text);
      modelRef.current = next;
      setModel(next);
      recordText(prev, next);
    },
    [setModel, recordText, revisionMode, author, policy],
  );

  /**
   * 跨段编辑（选区跨段时输入 / 删除 / 粘贴纯文本）：整次替换入一步撤销。被拒绝时不动 model，
   * 提示由选区显示；光标处删空不改 model、不记撤销；写入中返回 null。
   */
  const onRangeEdit = useCallback(
    (range: DocxRange, paragraphs: readonly string[]): DocxRangeEditOutcome | null => {
      const prev = modelRef.current;
      if (busy) return null;
      if (!prev) return NOT_READY;
      const result = applyRangeEdit(
        prev,
        range,
        paragraphs,
        rangeOptionsOf(prev, revisionMode, author, policy),
      );
      if (!result.ok) return result;
      if (result.model !== prev) {
        modelRef.current = result.model;
        setModel(result.model);
        recordText(result.undo.before, result.undo.after);
      }
      return { ok: true, caret: result.caret };
    },
    [busy, revisionMode, author, policy, setModel, recordText],
  );

  /** 右键菜单置灰、提前提示：与 onRangeEdit 同一套规则，只检查不改。 */
  const checkRange = useCallback(
    (range: DocxRange): DocxRangeEditRefusal | null => {
      const model = modelRef.current;
      if (!model) return { code: NOT_READY.code, blockIds: [] };
      const fail = checkRangeEdit(
        model,
        range,
        rangeOptionsOf(model, revisionMode, author, policy),
      );
      return fail ? { code: fail.code, blockIds: fail.blockIds } : null;
    },
    [revisionMode, author, policy],
  );
  // 选区层只调这两个口（接口.md §3.0），引用稳定。
  const rangeEditing = useMemo<DocxSelectionEditing>(
    () => ({ onRangeEdit, checkRange }),
    [onRangeEdit, checkRange],
  );

  // 查找替换（查找条调）：与跨段编辑同一套选项，每次调用一步撤销；写入中返回 null。
  const replacing = useMemo<DocxFindReplacing>(() => {
    const commit = (before: DocxModel, after: DocxModel) => {
      if (after === before) return;
      modelRef.current = after;
      setModel(after);
      recordText(before, after);
    };
    return {
      replaceOne: (target, query) => {
        const prev = modelRef.current;
        if (busy) return null;
        if (!prev) return { ok: false, code: NOT_READY.code, blockIds: [] };
        const options = rangeOptionsOf(prev, revisionMode, author, policy);
        const result = replaceDocxMatch(prev, target, query, options);
        if (!result.ok) return { ok: false, code: result.code, blockIds: result.blockIds };
        commit(result.undo.before, result.undo.after);
        return { ok: true, caret: result.caret };
      },
      replaceAll: (query) => {
        const prev = modelRef.current;
        if (busy) return null;
        if (!prev) return { replaced: 0, skipped: {}, truncated: false };
        const options = rangeOptionsOf(prev, revisionMode, author, policy);
        const result = replaceAllDocxMatches(prev, query, options);
        commit(result.undo.before, result.undo.after);
        return { replaced: result.replaced, skipped: result.skipped, truncated: result.truncated };
      },
    };
  }, [busy, revisionMode, author, policy, setModel, recordText]);

  return {
    editing,
    revisionMode,
    setRevisionMode,
    policy,
    author,
    defaultAuthor,
    setAuthor,
    notice: actions.notice,
    onParagraphChange,
    onRangeEdit,
    checkRange,
    rangeEditing,
    replacing,
    history,
  };
}
