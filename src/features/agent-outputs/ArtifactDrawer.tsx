import { useEffect, useMemo, useRef } from "react";
import {
  useArtifactOutputStore,
  type ArtifactPanelSection,
} from "../../stores/artifactOutputStore";
import { useTranslation } from "react-i18next";
import { ChatViewToolbar } from "../chat/layout-toolbar/ChatViewToolbar";
import { QUESTION_FILTER } from "../chat/master-slave/question/constants";
import { requestQuestionFocus } from "../chat/master-slave/question/questionFocus";
import { selectFilter, useQuestionStore } from "../chat/master-slave/question/questionStore";
import { useQuestionTableOwner } from "../chat/master-slave/question/useQuestionTableOwner";
import { ArtifactDrawerContent } from "./ArtifactDrawerContent";
import { ArtifactEntryBar } from "./ArtifactEntryBar";
import { ArtifactPeek } from "./ArtifactPeek";
import { QuestionPeek } from "./QuestionPeek";
import { useNewQuestionPeek } from "./useNewQuestionPeek";
import { useArtifactPanelOwner } from "./artifactPanelOwner";
import { PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR, useArtifactDisplayPref } from "./artifactDisplayPrefs";
import { artifactPeekListHeight } from "./artifactRows";
import {
  ARTIFACT_DRAWER_CLASS,
  ARTIFACT_DRAWER_CLOSED_CLASS,
  ARTIFACT_DRAWER_FLOATING_BOTTOM_PX,
  ARTIFACT_DRAWER_FLOATING_CLASS,
  ARTIFACT_DRAWER_INSET_PX,
  ARTIFACT_ENTRY_LAYOUT,
  ARTIFACT_ENTRY_OFFSET_PX,
  ARTIFACT_ENTRY_SIBLING_GAP_PX,
  ARTIFACT_PEEK_CHROME_PX,
  ARTIFACT_PEEK_GAP_PX,
  ARTIFACT_PEEK_RESERVE_VAR,
  ARTIFACT_PEEK_STACK_GAP_PX,
  artifactDrawerTopPx,
  artifactEntryBarWidthPx,
  artifactEntrySiblingsVisible,
} from "./drawerConstants";
import { ArtifactDrawerSplitter } from "./ArtifactDrawerSplitter";
import { writeArtifactDrawerWidth } from "./artifactDrawerWidthPrefs";
import { ARTIFACT_DRAWER_DEFAULT_WIDTH_PX, ARTIFACT_DRAWER_GAP_PX } from "./drawerSizing";
import { useArtifactDrawerDock } from "./useArtifactDrawerDock";
import { usePeekTopAvoidingPinned } from "./usePeekTopAvoidingPinned";

const DRAWER_ID = "artifact-list-drawer";

export interface ArtifactDrawerProps {
  /** 当前对话；收起小窗只列它的新产物，大窗口的「本对话」也以它为准。 */
  threadId: string | null;
}

/**
 * 对话区里的「最终产物」：右上角的幽灵入口、收起时的新产物小窗、展开后的磨砂大窗口。
 * 须渲染在对话列表之前（同级），定位以对话视图根节点为参照。
 *
 * 浮层时窗口上 / 右留 `ARTIFACT_DRAWER_INSET_PX`，底边与输入框卡片底边对齐（盖在输入框
 * 右侧之上）；点外部 / Esc 收起。
 * 固定且对话区够宽时常驻（无底色、融进界面，消息和输入框挤到左边），只有关闭按钮能收起；
 * 太窄时暂时退回浮层，按浮层处理（点外部 / Esc 收起），变宽后自动恢复常驻。产物列表是全局的，同一窗口只该挂一个——由调用方
 * 保证只在激活的对话视图里渲染。
 */
export function ArtifactDrawer({ threadId }: ArtifactDrawerProps) {
  const { t } = useTranslation("artifacts");
  const { t: tChat } = useTranslation("chat");
  const owner = useArtifactPanelOwner();
  // 设置里关掉「在右侧产物栏显示」：不要产物入口、小窗和角标，待确定照旧。
  const showArtifacts = useArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR);
  // 分屏时每栏都挂着抽屉，只有点开它的那一栏展开，其余栏照常只显示入口。
  const ownedOpen = useArtifactOutputStore(
    (state) => state.panelOpen && (state.panelOwner === null || state.panelOwner === owner),
  );
  const pinned = useArtifactOutputStore((state) => state.pinned);
  const reminders = useArtifactOutputStore((state) => state.reminders);
  const unseenIds = useArtifactOutputStore((state) => state.unseenIds);
  const items = useArtifactOutputStore((state) => state.items);
  const attentionTick = useArtifactOutputStore((state) => state.attentionTick);
  const openPanel = useArtifactOutputStore((state) => state.openPanel);
  const closePanel = useArtifactOutputStore((state) => state.closePanel);
  const storedSection = useArtifactOutputStore((state) => state.panelSection);
  const masterId = useQuestionTableOwner(threadId);
  // 没有待确定表的对话只有产物面板；产物栏关掉后只剩待确定，都没有时窗口不展开。
  const section: ArtifactPanelSection = !masterId
    ? "artifacts"
    : showArtifacts
      ? storedSection
      : "questions";
  const panelOpen = ownedOpen && (showArtifacts || section === "questions");
  const entryCount = [masterId !== null, showArtifacts].filter(Boolean).length;
  const requestClosePanel = useArtifactOutputStore((state) => state.requestClosePanel);
  const rootRef = useRef<HTMLDivElement>(null);
  const dock = useArtifactDrawerDock(rootRef, panelOpen, pinned);
  const { canDock, docked, widthPx } = dock;
  // 松手 / 按键：写一次偏好，再放掉本地宽度（偏好已是同一值，不会回跳）。
  const commitWidth = (width: number) => {
    writeArtifactDrawerWidth(width);
    dock.setDragWidth(null);
  };
  const setPanelDocked = useArtifactOutputStore((state) => state.setPanelDocked);

  // 只由展开的那一栏写常驻状态，否则别栏挂载 / 切标签会把它冲成 false。
  useEffect(() => {
    if (!panelOpen) return;
    setPanelDocked(docked);
    return () => setPanelDocked(false);
  }, [panelOpen, docked, setPanelDocked]);

  const pendingRows = useMemo(() => {
    if (!threadId || unseenIds.length === 0) return [];
    const unseen = new Set(unseenIds);
    return items.filter((row) => row.thread_id === threadId && unseen.has(row.id));
  }, [items, threadId, unseenIds]);
  const artifactPeekVisible =
    showArtifacts && !panelOpen && reminders.peek && pendingRows.length > 0;
  // 待确定新问题：只在有待确定表的对话里，窗口收起且开了小窗提醒时收集。
  const questionPeek = useNewQuestionPeek(masterId, !panelOpen && reminders.peek);
  const questionPeekVisible = masterId !== null && questionPeek.rows.length > 0;
  const peekVisible = artifactPeekVisible || questionPeekVisible;
  // 窗口正显示产物时不亮点；开着待确定时新产物只在入口上提醒，不自动切过去。
  const showingArtifacts = panelOpen && section === "artifacts";
  const unread = showArtifacts && !showingArtifacts && reminders.badge && unseenIds.length > 0;
  // 两个小窗同时出现时上下叠放（待确定在上、产物在下），提纲让位按两者总高度算。
  const questionPeekHeight = questionPeekVisible
    ? ARTIFACT_PEEK_CHROME_PX + artifactPeekListHeight(questionPeek.rows.length)
    : 0;
  const artifactPeekHeight = artifactPeekVisible
    ? ARTIFACT_PEEK_CHROME_PX + artifactPeekListHeight(pendingRows.length)
    : 0;
  const stackGap = questionPeekVisible && artifactPeekVisible ? ARTIFACT_PEEK_STACK_GAP_PX : 0;
  const peekHeight = questionPeekHeight + stackGap + artifactPeekHeight;
  const peekTop = usePeekTopAvoidingPinned(rootRef, peekVisible, peekHeight);
  const artifactPeekTop = peekTop + questionPeekHeight + stackGap;
  const entryBarWidth = artifactEntryBarWidthPx(entryCount);
  // 入口栏空了时编辑器开关贴到原来入口的位置，不留间距。
  const siblingsRight =
    ARTIFACT_ENTRY_OFFSET_PX + (entryCount > 0 ? entryBarWidth + ARTIFACT_ENTRY_SIBLING_GAP_PX : 0);

  // 点小窗里的问题：打开待确定并定位到那张卡（筛选不含待答时切回待答，卡片才渲染得出来）。
  const openQuestion = (questionId: string) => {
    if (!masterId) return;
    const questions = useQuestionStore.getState();
    const filter = selectFilter(questions, masterId);
    if (filter !== QUESTION_FILTER.PENDING && filter !== QUESTION_FILTER.ALL) {
      questions.setFilter(masterId, QUESTION_FILTER.PENDING);
    }
    requestQuestionFocus(questionId);
    openPanel(undefined, owner, "questions");
  };

  // 各开各的面板：点当前已打开的那个收起，点另一个直接切过去。
  const toggleSection = (next: ArtifactPanelSection) => {
    if (panelOpen && section === next) closePanel();
    else openPanel(undefined, owner, next);
  };

  useEffect(() => {
    if (!panelOpen || docked) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      requestClosePanel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestClosePanel();
    };
    // 捕获阶段监听：编辑器、终端等控件会在冒泡阶段 stopPropagation，点它们也得算点到外面。
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [panelOpen, docked, requestClosePanel]);

  // 小窗出现时问题提纲下移到它下方（含为吸顶气泡让出的下移量），不被盖住。
  useEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!host) return;
    if (!peekVisible) {
      host.style.removeProperty(ARTIFACT_PEEK_RESERVE_VAR);
      return;
    }
    const reserve = peekTop + peekHeight + ARTIFACT_PEEK_GAP_PX;
    host.style.setProperty(ARTIFACT_PEEK_RESERVE_VAR, `${reserve}px`);
    return () => {
      host.style.removeProperty(ARTIFACT_PEEK_RESERVE_VAR);
    };
  }, [peekVisible, peekTop, peekHeight]);

  const drawerTone = !panelOpen
    ? ARTIFACT_DRAWER_CLOSED_CLASS
    : docked
      ? ""
      : ARTIFACT_DRAWER_FLOATING_CLASS;
  const bottom = docked ? ARTIFACT_DRAWER_INSET_PX : ARTIFACT_DRAWER_FLOATING_BOTTOM_PX;
  const layout = ARTIFACT_ENTRY_LAYOUT;
  const top = artifactDrawerTopPx(layout);

  return (
    // `data-artifact-entry` 供 index.css 把同级对话列表里的问题提纲让开入口 / 小窗 / 窗口；
    // `data-artifact-docked` 让同级的消息列表和输入框给常驻的窗口让位。
    <div
      ref={rootRef}
      data-testid="artifact-drawer"
      data-artifact-entry
      data-artifact-open={panelOpen ? "" : undefined}
      data-artifact-docked={docked ? "" : undefined}
    >
      <ArtifactEntryBar
        masterId={masterId}
        showArtifacts={showArtifacts}
        panelOpen={panelOpen}
        section={section}
        unread={unread}
        unseenCount={unseenIds.length}
        attentionTick={attentionTick}
        controlsId={DRAWER_ID}
        onToggle={toggleSection}
      />
      <ChatViewToolbar
        hidden={!artifactEntrySiblingsVisible(panelOpen, layout)}
        right={siblingsRight}
      />
      {masterId ? (
        <QuestionPeek
          masterId={masterId}
          rows={questionPeek.rows}
          visible={questionPeekVisible}
          top={peekTop}
          entryBarWidth={entryBarWidth}
          onOpenQuestion={openQuestion}
          onExpand={() => openPanel(undefined, owner, "questions")}
          onDismissOne={questionPeek.dismissOne}
          onDismissAll={questionPeek.dismissAll}
        />
      ) : null}
      {showArtifacts && (
        <ArtifactPeek
          rows={pendingRows}
          visible={artifactPeekVisible}
          top={artifactPeekTop}
          entryBarWidth={entryBarWidth}
          onExpand={() => openPanel("thread", owner, "artifacts")}
        />
      )}
      <div
        id={DRAWER_ID}
        role={docked ? "complementary" : "dialog"}
        aria-label={
          section === "questions"
            ? tChat("masterSlave.question.section.questions")
            : t("panel.title")
        }
        aria-hidden={!panelOpen}
        className={`${ARTIFACT_DRAWER_CLASS} ${drawerTone}`}
        style={{
          top,
          right: ARTIFACT_DRAWER_INSET_PX,
          bottom,
          width: widthPx === null ? `calc(100% - ${ARTIFACT_DRAWER_GAP_PX}px)` : widthPx,
        }}
      >
        {/* 收起时不挂列表：每个窗口的激活对话都带着这个入口，没必要常驻订阅会话列表。 */}
        {panelOpen && (
          <ArtifactDrawerContent
            threadId={threadId}
            masterId={masterId}
            section={section}
            canDock={canDock}
            docked={docked}
            onOpenQuestions={() => toggleSection("questions")}
          />
        )}
      </div>
      {docked && widthPx !== null && (
        <ArtifactDrawerSplitter
          widthPx={widthPx}
          maxPx={dock.maxPx}
          containerPx={dock.containerPx}
          resizing={dock.resizing}
          top={top}
          bottom={bottom}
          onDrag={dock.setDragWidth}
          onCommit={commitWidth}
          onReset={() => commitWidth(ARTIFACT_DRAWER_DEFAULT_WIDTH_PX)}
        />
      )}
    </div>
  );
}
