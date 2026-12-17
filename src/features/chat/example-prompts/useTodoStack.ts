/**
 * 待办卡 / 待办摞的交互状态（方案 §3.2、§3.3、§12）：展开收起、「稍后」、接收、确认框、打开详情。
 *
 * - 「稍后」和接收走的只在这个空白页里不再出现（按对话记，换一个对话就清空）；
 * - 顶上那件走了：它先退场，其余卡片 FLIP 补位，下一件从下面 8px 用弹簧升上来；最后一件走了整张卡退场；
 * - 展开区里的那件走了：按普通卡片退场 + 补位；摞里只剩一件时自动收起；
 * - 卡片区还折叠着（有模糊）时点展开：先走一遍下滑展开，展开完再亮出展开区。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useIssuesPageRequestStore } from "../../issues/issuesPageRequestStore";
import { EXAMPLE_TODO_SLOT_ID } from "./constants";
import { exitCard, type CardReflow } from "./useCardReflow";
import type { RevealMode } from "./useExampleReveal";
import { acceptTodo, type TodoAcceptOptions } from "./todoAccept";
import type { TodoCandidate } from "./todoCandidates";
import { useTodoCardStore } from "./todoCardStore";
import { concealExpandedRow, riseNextTodo } from "./todoMotion";
import { useTodoCandidates } from "./useTodoCandidates";

const NO_IDS: ReadonlySet<string> = new Set();
const DIRECT_OPTIONS: TodoAcceptOptions = { allowExec: false };

/** 打开待办页上这件的详情（任务卡 / 待接入弹窗 / 任务详情）。 */
export function openTodoDetail(todo: TodoCandidate): void {
  const page = useIssuesPageRequestStore.getState();
  if (todo.kind === "offer") page.open({ offerId: todo.offer.shareUuid });
  else if (todo.kind === "intake") page.open({ intakeId: todo.item.id });
  else page.open({ issueId: todo.issue.id });
}

function todoElement(root: HTMLElement | null, id: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-todo-card="${id}"]`) ?? null;
}

const withId = (ids: ReadonlySet<string>, id: string) => new Set([...ids, id]);
const withoutId = (ids: ReadonlySet<string>, id: string) => {
  const next = new Set(ids);
  next.delete(id);
  return next;
};

export interface TodoStackDeps {
  threadId: string | null;
  containerRef: RefObject<HTMLElement | null>;
  cards: CardReflow;
  revealMode: RevealMode;
  folded: boolean;
  reveal: () => void;
}

export function useTodoStack({
  threadId,
  containerRef,
  cards,
  revealMode,
  folded,
  reveal,
}: TodoStackDeps) {
  const [dismissedBy, setDismissedBy] = useState({ thread: threadId, ids: NO_IDS });
  const dismissed = dismissedBy.thread === threadId ? dismissedBy.ids : NO_IDS;
  const [held, setHeld] = useState<ReadonlySet<string>>(NO_IDS);
  const todos = useTodoCandidates(dismissed, held);
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState<TodoCandidate | null>(null);
  const busy = useTodoCardStore((s) => s.busy);
  const errors = useTodoCardStore((s) => s.errors);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const pendingExpand = useRef(false);
  const riseNext = useRef(false);
  const todosRef = useRef(todos);
  todosRef.current = todos;

  const showExpanded = expanded && todos.length > 1;

  const expand = useCallback(() => {
    if (folded) {
      pendingExpand.current = true;
      reveal();
      return;
    }
    cards.reflow(() => setExpanded(true));
  }, [folded, reveal, cards]);

  useEffect(() => {
    if (revealMode === "collapsed") pendingExpand.current = false;
    if (revealMode !== "revealed" || !pendingExpand.current) return;
    pendingExpand.current = false;
    cards.reflow(() => setExpanded(true));
  }, [revealMode, cards]);

  const collapse = useCallback(async () => {
    await concealExpandedRow(rowRef.current);
    cards.reflow(() => setExpanded(false));
  }, [cards]);

  const toggle = useCallback(() => {
    if (showExpanded) void collapse();
    else expand();
  }, [showExpanded, collapse, expand]);

  useLayoutEffect(() => {
    if (!riseNext.current) return;
    riseNext.current = false;
    const top = todos[0];
    if (top) riseNextTodo(todoElement(containerRef.current, top.id));
  });

  /** 这件从空白页上拿掉：先播动画，再记进「已拿掉」。 */
  const leave = useCallback(
    async (todo: TodoCandidate) => {
      const list = todosRef.current;
      const commit = () => {
        setDismissedBy((prev) => ({
          thread: threadId,
          ids: withId(prev.thread === threadId ? prev.ids : NO_IDS, todo.id),
        }));
        setHeld((prev) => withoutId(prev, todo.id));
        if (list.length <= 2) setExpanded(false);
      };
      if (list.length <= 1) return cards.removeCard(EXAMPLE_TODO_SLOT_ID, commit);
      if (list[0]?.id !== todo.id) return cards.removeCard(todo.id, commit);
      await exitCard(todoElement(containerRef.current, todo.id) ?? undefined);
      riseNext.current = true;
      cards.reflow(commit);
    },
    [threadId, cards, containerRef],
  );

  const runAccept = useCallback(
    async (todo: TodoCandidate, options: TodoAcceptOptions) => {
      setHeld((prev) => withId(prev, todo.id));
      const store = useTodoCardStore.getState();
      const ok = await store.run(todo.id, () => acceptTodo(todo, threadId, options));
      if (ok) await leave(todo);
      else setHeld((prev) => withoutId(prev, todo.id));
    },
    [threadId, leave],
  );

  const accept = useCallback(
    (todo: TodoCandidate) => {
      if (todo.accept === "view") openTodoDetail(todo);
      else if (todo.accept === "confirm") setConfirming(todo);
      else void runAccept(todo, DIRECT_OPTIONS);
    },
    [runAccept],
  );

  const confirm = useCallback(
    (options: TodoAcceptOptions) => {
      const todo = confirming;
      setConfirming(null);
      if (todo) void runAccept(todo, options);
    },
    [confirming, runAccept],
  );

  return {
    todos,
    expanded: showExpanded,
    rowRef,
    busy,
    errors,
    confirming,
    toggle,
    collapse,
    accept,
    confirm,
    cancelConfirm: () => setConfirming(null),
    later: (todo: TodoCandidate) => void leave(todo),
    dismissError: (todo: TodoCandidate) => useTodoCardStore.getState().dismissError(todo.id),
    open: openTodoDetail,
    seeAll: () => useIssuesPageRequestStore.getState().open({}),
  };
}

export type TodoStack = ReturnType<typeof useTodoStack>;
