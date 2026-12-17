import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginStarterCard } from "../../../generated/commands";
import { useIsSideAskThread } from "../../side-ask/sideAsk";
import {
  EXAMPLE_GRID_COLS_CLASS,
  EXAMPLE_PEEK_HEIGHT_PX,
  EXAMPLE_PROMPTS_INNER_CLASS,
  EXAMPLE_PROMPTS_INNER_COMPACT_CLASS,
  EXAMPLE_PROMPTS_TEST_ID,
  EXAMPLE_PROMPTS_TITLE_CLASS,
  EXAMPLE_PROMPTS_TITLE_KEY,
  EXAMPLE_PROMPTS_WRAP_CLASS,
  EXAMPLE_PROMPTS_WRAP_COMPACT_CLASS,
  EXAMPLE_FOLDED_ATTR,
  EXAMPLE_REST_CLASS,
  EXAMPLE_REST_FOLDED_CLASS,
  EXAMPLE_REST_GAP_PX,
  EXAMPLE_REST_GRID_CLASS,
  EXAMPLE_REVEAL_ATTR,
  EXAMPLE_TODO_SPAN_CLASS,
} from "./constants";
import { ExampleFog } from "./ExampleFog";
import {
  PREF_KEY_EXAMPLES_MORE,
  PREF_KEY_EXAMPLES_SHOW,
  hideExampleCard,
  setPluginExamplePref,
  useExampleTogglePref,
  useHiddenExampleCards,
} from "./examplePrefs";
import { StarterViewPopover } from "./card-view/StarterViewPopover";
import { useStarterViewAutoClose } from "./card-view/starterViewHooks";
import { closeStarterView } from "./card-view/starterViewStore";
import { buildExampleSlots, splitFirstRow, type ExampleSlot } from "./exampleSlots";
import { handlePluginCardClick, type PluginCardClickDeps } from "./pluginCardActions";
import { sendStarterPrompt } from "./pluginCardSend";
import { PluginExampleCard } from "./PluginExampleCard";
import { PresetExampleCard } from "./PresetExampleCard";
import { pickPresets } from "./presets";
import { TodoHandoffDialog } from "./TodoHandoffDialog";
import { TodoExpandedRow, TodoSlot } from "./TodoStack";
import { useCardReflow } from "./useCardReflow";
import { useExampleLayout } from "./useExampleLayout";
import { useExampleReveal } from "./useExampleReveal";
import { usePluginCandidates } from "./usePluginStarterCards";
import { usePresetContext } from "./usePresetContext";
import { useTodoStack } from "./useTodoStack";
import "./exampleCards.css";

export interface ChatExamplePromptsProps {
  /** 调用方判断的「普通空白新对话」：没有消息、不是只读子代理、不是专注模式。 */
  visible: boolean;
  threadId: string | null;
  compact: boolean;
  /** 只把示例填进输入框，不直接发送。 */
  onPick: (text: string) => void;
}

/** 新对话输入框下方的示例卡；旁问对话、关了总开关时不显示。 */
export function ChatExamplePrompts(props: ChatExamplePromptsProps) {
  const sideAsk = useIsSideAskThread(props.threadId);
  const enabled = useExampleTogglePref(PREF_KEY_EXAMPLES_SHOW);
  if (!props.visible || sideAsk || !enabled) return null;
  return <ExampleCardArea {...props} />;
}

function ExampleCardArea({ threadId, compact, onPick }: ChatExamplePromptsProps) {
  const { t } = useTranslation("chat");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const restRef = useRef<HTMLDivElement | null>(null);
  const fogRef = useRef<HTMLDivElement | null>(null);
  const layout = useExampleLayout(innerRef, compact);
  const showMore = useExampleTogglePref(PREF_KEY_EXAMPLES_MORE);
  const hidden = useHiddenExampleCards();
  const plugins = usePluginCandidates(hidden);
  const ctx = usePresetContext(threadId);
  const cards = useCardReflow(innerRef);
  const [restCount, setRestCount] = useState(0);
  const { mode, reveal, folded } = useExampleReveal({ wrapRef, restRef, fogRef }, restCount > 0);
  const todo = useTodoStack({
    threadId,
    containerRef: innerRef,
    cards,
    revealMode: mode,
    folded,
    reveal,
  });

  const slots = useMemo(
    () =>
      buildExampleSlots({
        todos: todo.todos,
        plugins,
        presets: pickPresets(ctx),
        layout,
        showMore,
        hidden,
      }),
    [todo.todos, plugins, ctx, layout, showMore, hidden],
  );
  // 一列的窄档不折叠：全部排在一起。
  const { firstRow, rest } = layout.foldable
    ? splitFirstRow(slots, layout)
    : { firstRow: slots, rest: [] };
  // 折叠与否要先知道后面还有没有卡；待办的展开又要读折叠状态，所以件数慢一拍同步。
  useLayoutEffect(() => setRestCount(rest.length), [rest.length]);
  const hide = useCallback(
    (id: string) => void cards.removeCard(id, () => hideExampleCard(id)),
    [cards],
  );
  // 「不再显示这个插件的卡」：点的那张走退场动画，同插件的其余几张随补位一起消失。
  const hidePlugin = useCallback(
    (id: string, pluginId: string) =>
      void cards.removeCard(id, () => setPluginExamplePref(pluginId, false)),
    [cards],
  );
  const clickDeps = useMemo<PluginCardClickDeps>(
    () => ({
      threadId,
      onPick,
      onSend: (prompt, sent) => sendStarterPrompt(threadId, prompt, sent),
    }),
    [threadId, onPick],
  );
  // 点另一张卡的主按钮：先关查看浮层再执行。
  const pickPlugin = useCallback(
    (card: PluginStarterCard) => {
      closeStarterView();
      handlePluginCardClick(card, clickDeps);
    },
    [clickDeps],
  );
  // 查看浮层只认当前卡位里的插件卡：打开的那张不在了就关，apply 时也在这里重核。
  const pluginSlots = useMemo(
    () => slots.flatMap((slot) => (slot.kind === "plugin" ? [slot.plugin] : [])),
    [slots],
  );
  const pluginCards = useMemo(() => pluginSlots.map((plugin) => plugin.card), [pluginSlots]);
  // 卡位还在但刷新后的卡已不带 view（动态卡 view 不合规被丢掉）也算消失。
  const viewSlotIds = useMemo(
    () => new Set(pluginSlots.filter((p) => p.card.view).map((p) => p.id)),
    [pluginSlots],
  );
  useStarterViewAutoClose(threadId, viewSlotIds);
  const vars = useMemo(() => ({ name: ctx.recentArtifactName ?? "" }), [ctx.recentArtifactName]);

  const narrow = layout.tier === "narrow";
  const gridClass = EXAMPLE_GRID_COLS_CLASS[layout.tier];
  const renderSlot = (slot: ExampleSlot) => {
    if (slot.kind === "todo") {
      return (
        <TodoSlot
          key={slot.id}
          stack={todo}
          stackable={layout.stackable}
          spanClass={EXAMPLE_TODO_SPAN_CLASS[layout.tier]}
        />
      );
    }
    if (slot.kind === "plugin") {
      return (
        <PluginExampleCard
          key={slot.id}
          id={slot.id}
          card={slot.plugin.card}
          narrow={narrow}
          onClick={pickPlugin}
          onHide={hide}
          onHidePlugin={hidePlugin}
        />
      );
    }
    return (
      <PresetExampleCard
        key={slot.id}
        id={slot.id}
        preset={slot.preset}
        narrow={narrow}
        vars={vars}
        onPick={onPick}
        onHide={hide}
      />
    );
  };
  const foldHeight = EXAMPLE_REST_GAP_PX + EXAMPLE_PEEK_HEIGHT_PX;

  return (
    <div
      ref={wrapRef}
      className={compact ? EXAMPLE_PROMPTS_WRAP_COMPACT_CLASS : EXAMPLE_PROMPTS_WRAP_CLASS}
      data-testid={EXAMPLE_PROMPTS_TEST_ID}
      {...(mode === "collapsed" ? {} : { [EXAMPLE_REVEAL_ATTR]: mode })}
    >
      <div
        ref={innerRef}
        className={compact ? EXAMPLE_PROMPTS_INNER_COMPACT_CLASS : EXAMPLE_PROMPTS_INNER_CLASS}
      >
        <p className={EXAMPLE_PROMPTS_TITLE_CLASS}>{t(EXAMPLE_PROMPTS_TITLE_KEY)}</p>
        <div>
          <div className={gridClass} data-testid="example-first-row">
            {firstRow.map(renderSlot)}
          </div>
          {todo.expanded && layout.stackable && (
            <TodoExpandedRow stack={todo} gridClass={gridClass} />
          )}
          {rest.length > 0 && (
            <div
              ref={restRef}
              data-testid="example-rest"
              className={`${EXAMPLE_REST_CLASS} ${folded ? EXAMPLE_REST_FOLDED_CLASS : ""}`}
              style={folded ? { maxHeight: foldHeight } : undefined}
            >
              <div
                className={`${EXAMPLE_REST_GRID_CLASS} ${gridClass}`}
                {...(folded ? { [EXAMPLE_FOLDED_ATTR]: "" } : {})}
                onFocus={reveal}
              >
                {rest.map(renderSlot)}
              </div>
              {mode !== "revealed" && (
                <ExampleFog
                  ref={fogRef}
                  heightPx={foldHeight}
                  hiddenCount={rest.length}
                  interactive={mode === "collapsed"}
                  fadingIn={mode === "collapsing"}
                  onReveal={reveal}
                />
              )}
            </div>
          )}
        </div>
      </div>
      {todo.confirming && (
        <TodoHandoffDialog
          todo={todo.confirming}
          onConfirm={todo.confirm}
          onCancel={todo.cancelConfirm}
        />
      )}
      <StarterViewPopover cards={pluginCards} clickDeps={clickDeps} />
    </div>
  );
}
