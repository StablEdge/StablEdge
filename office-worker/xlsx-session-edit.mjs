/**
 * `xlsx.session.edit`（设计第 4.2 节、附录 A）：把一批编辑 op 写进会话的草稿覆盖层，按依赖重算，
 * 回传反向 op、补丁和失效块。
 *
 * 入参 `{ sessionId, baseRev, ops, cachedBlocks }`；返回
 * `{ rev, inverse, patches, invalidBlocks, layoutChanged, sheetsChanged, partial, newStyles }`。
 * 只改值的批次走草稿（本文件），newStyles 恒为 null；有结构类 op、快照回滚，或会改到格子样式（填充带源格样式）
 * 的批次走 xlsx-session-structure.mjs（改部件 + 快照撤销，反向 op 只还原值还不了样式）。
 * ops 为空时是轮询：只取后台补算好的格子，rev 不变。
 *
 * 会话本身（打开、行索引、读块、格子编码）是批 1 的 xlsx-session*.mjs；这里只通过注入的
 * `getSession` / `createAdapter` / `createView` 用它，测试里可以换成内存假实现。
 *
 * baseRev 对不上抛 OFFICE_OP_INVALID（worker_codes.rs 已登记、能透传）；前端串行发，出现即 bug。
 * 两条路径的回包都过 withCfRefresh（xlsx-session-cf.mjs）：和条件格式区域相交的已缓存块并进 invalidBlocks。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { XlsxDraft } from "./xlsx-draft.mjs";
import { applyDraftOps, draftOpsChangeStyles } from "./xlsx-draft-ops.mjs";
import { collectDrained, recalcAfterEdit } from "./xlsx-draft-recalc.mjs";
import { withCfRefresh } from "./xlsx-session-cf.mjs";
import { editStructural, isStructuralBatch } from "./xlsx-session-structure.mjs";

const drafts = new WeakMap();

/** 会话的草稿；还没有就建一个（第一次编辑时）。 */
export function draftOf(session, createAdapter) {
  let draft = drafts.get(session);
  if (!draft) {
    draft = new XlsxDraft(createAdapter(session));
    drafts.set(session, draft);
  }
  return draft;
}

/** 只看不建：读块挂点用，没编辑过的会话不建草稿。 */
export function peekDraft(session) {
  return drafts.get(session) ?? null;
}

/** 会话关闭（挂点 onClose）：停后台补算，丢草稿。结构类 op 前也用它摘下草稿（草稿对象留在快照里）。 */
export function dropDraft(session) {
  const draft = drafts.get(session);
  if (draft) draft.closed = true;
  drafts.delete(session);
}

/** 快照回滚：把快照里的草稿挂回去（null = 没有草稿）。 */
function attachDraft(session, draft) {
  if (!draft) {
    drafts.delete(session);
    return;
  }
  draft.closed = false;
  drafts.set(session, draft);
}

function checkBaseRev(session, params) {
  const baseRev = Number(params?.baseRev);
  if (baseRev !== session.rev) {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.OP_INVALID,
      `baseRev ${params?.baseRev} does not match session rev ${session.rev}`,
    );
  }
}

/** 结构类路径用的草稿开关（不经会话表，测试也用它）。 */
export function structuralEnv(session, { ensureSources, createAdapter }) {
  return {
    ensureSources,
    drafts: {
      peek: peekDraft,
      ensure: (target) => draftOf(target, createAdapter),
      attach: attachDraft,
      detach: dropDraft,
    },
  };
}

/** 不经会话表，直接对一个会话对象执行只改值的 edit（测试和挂点共用）。view 见 xlsx-draft-recalc。 */
export function editSession(session, draft, view, params) {
  checkBaseRev(session, params);
  const ops = Array.isArray(params?.ops) ? params.ops : [];
  const cached = params?.cachedBlocks;
  if (ops.length === 0) {
    return { rev: session.rev, inverse: [], ...collectDrained(draft, view, cached), newStyles: null };
  }
  const { inverse, changed } = applyDraftOps(draft, ops);
  session.rev += 1;
  return { rev: session.rev, inverse, ...recalcAfterEdit(draft, view, changed, cached), newStyles: null };
}

/**
 * worker 方法实现：`{ getSession, ensureSources, createAdapter, createView }` 由会话层注入。
 * ensureSources(session) 先把要读的表 XML 备好（大表落盘，附录 A.8 11-19 15:4x），之后草稿同步读。
 */
export function createSessionEditHandler({ getSession, ensureSources, createAdapter, createView }) {
  return async function handleSessionEdit(params) {
    const session = getSession(params?.sessionId);
    await ensureSources(session);
    const ops = params?.ops;
    if (isStructuralBatch(ops) || (ops?.length > 0 && draftOpsChangeStyles(draftOf(session, createAdapter), ops))) {
      checkBaseRev(session, params);
      const result = editStructural(session, structuralEnv(session, { ensureSources, createAdapter }), ops);
      return withCfRefresh(session, result, params?.cachedBlocks);
    }
    const result = editSession(session, draftOf(session, createAdapter), createView(session), params);
    return withCfRefresh(session, result, params?.cachedBlocks);
  };
}
