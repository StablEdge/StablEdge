/**
 * 脚本预览条（界面稿 `uiux-1118/html-script-preview`）：状态点 + 说明、联网三档、重新运行、
 * 「运行脚本」开关。只在页面有脚本时出现（Q8）。跑不起来时说明原因并给「重试」。
 *
 * 渲染在 iframe 与注释覆盖层所在容器的上方（兄弟节点），不占那个容器的高度。
 */
import { Check, ChevronDown, RotateCw, Wifi } from "../../../shared/ui/icons";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { HtmlPreviewNetwork } from "../../../generated/commands";
import { MenuDropdown } from "../../../components/editor/FileViewMenu";
import { CHAT_DROPDOWN_OPTION_HOVER } from "../../../components/Chat/dropdownStyles";
import { Switch } from "../../../shared/ui/Switch";
import { HTML_PREVIEW_NETWORK_ORDER } from "./constants";
import { FREEZE_STATUS, type CommentFreeze } from "./useCommentFreeze";
import { SCRIPT_BAR_STATE, type ScriptBarState, type ScriptFrameState } from "./useScriptFrame";

const STATE_KEY: Record<ScriptBarState, string> = {
  [SCRIPT_BAR_STATE.RUNNING]: "file.htmlRunStateRunning",
  [SCRIPT_BAR_STATE.STARTING]: "file.htmlRunStateStarting",
  [SCRIPT_BAR_STATE.OFF]: "file.htmlRunStateStatic",
  [SCRIPT_BAR_STATE.FAILED]: "file.htmlRunStateStatic",
};
const HINT_KEY: Record<ScriptBarState, string | null> = {
  [SCRIPT_BAR_STATE.RUNNING]: "file.htmlRunHintRunning",
  [SCRIPT_BAR_STATE.STARTING]: null,
  [SCRIPT_BAR_STATE.OFF]: "file.htmlRunHintOff",
  [SCRIPT_BAR_STATE.FAILED]: "file.htmlRunHintFailed",
};
const DOT_CLASS: Record<ScriptBarState, string> = {
  [SCRIPT_BAR_STATE.RUNNING]: "bg-success",
  [SCRIPT_BAR_STATE.STARTING]: "bg-fg-subtle animate-pulse",
  [SCRIPT_BAR_STATE.OFF]: "bg-fg-subtle",
  [SCRIPT_BAR_STATE.FAILED]: "bg-fg-subtle",
};
const NETWORK_NAME_KEY: Record<HtmlPreviewNetwork, string> = {
  offline: "file.htmlRunNetworkOffline",
  resources: "file.htmlRunNetworkResources",
  full: "file.htmlRunNetworkFull",
};
const NETWORK_DESC_KEY: Record<HtmlPreviewNetwork, string> = {
  offline: "file.htmlRunNetworkOfflineDesc",
  resources: "file.htmlRunNetworkResourcesDesc",
  full: "file.htmlRunNetworkFullDesc",
};

const BAR_BUTTON_CLASS =
  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-fg-secondary hover:bg-surface-hover hover:text-fg";
const ICON_BUTTON_CLASS =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg";

function NetworkMenu({ frame }: { frame: ScriptFrameState }) {
  const { t } = useTranslation("editor");
  const { network, inWorkspace, setNetwork } = frame.session;
  const title =
    inWorkspace === false ? t("file.htmlRunNetworkOutside") : t("file.htmlRunNetworkTitle");
  return (
    <MenuDropdown
      testId="html-preview-network"
      title={title}
      triggerClassName={BAR_BUTTON_CLASS}
      trigger={
        <>
          <Wifi size={13} />
          {t("file.htmlRunNetworkLabel", { level: t(NETWORK_NAME_KEY[network]) })}
          <ChevronDown size={12} />
        </>
      }
    >
      {(close) => (
        <div className="w-80">
          {HTML_PREVIEW_NETWORK_ORDER.map((level) => (
            <button
              key={level}
              type="button"
              role="menuitemradio"
              aria-checked={level === network}
              data-testid={`html-preview-network-${level}`}
              className={`flex w-full items-start gap-2 px-3 py-1.5 text-left ${CHAT_DROPDOWN_OPTION_HOVER}`}
              onClick={() => {
                close();
                if (level !== network) setNetwork(level);
              }}
            >
              <span className="mt-0.5 flex w-4 shrink-0 justify-center text-brand-500">
                {level === network && <Check size={14} />}
              </span>
              <span className="min-w-0">
                <span className="block text-body text-fg">{t(NETWORK_NAME_KEY[level])}</span>
                <span className="block text-caption text-fg-muted">
                  {t(NETWORK_DESC_KEY[level])}
                </span>
              </span>
            </button>
          ))}
          <div className="mt-1 border-t border-line px-3 pb-1 pt-1.5 text-caption text-fg-muted">
            {t("file.htmlRunNetworkFoot")}
          </div>
        </div>
      )}
    </MenuDropdown>
  );
}

interface BarText {
  state: string;
  hint: string | null;
  dot: string;
  /** 写到 data-state 上，供测试和实机排查。 */
  testState: string;
}

/** 评论冻结优先于脚本状态；运行中有脚本报错时用报错替换说明。 */
function barText(
  t: TFunction<"editor">,
  frame: ScriptFrameState,
  freeze: CommentFreeze | null,
): BarText {
  if (freeze?.status === FREEZE_STATUS.FROZEN) {
    const blank = freeze.blankCanvases;
    return {
      state: t("file.htmlRunStateFrozen"),
      hint:
        blank > 0 ? t("file.htmlRunHintFrozenBlank", { n: blank }) : t("file.htmlRunHintFrozen"),
      dot: "bg-warning",
      testState: FREEZE_STATUS.FROZEN,
    };
  }
  if (freeze?.status === FREEZE_STATUS.FAILED) {
    return {
      state: t("file.htmlRunStateStatic"),
      hint: t("file.htmlRunHintFreezeFailed"),
      dot: DOT_CLASS[SCRIPT_BAR_STATE.OFF],
      testState: "freeze-failed",
    };
  }
  const { barState, scriptError } = frame;
  const hintKey = HINT_KEY[barState];
  const erred = barState === SCRIPT_BAR_STATE.RUNNING && scriptError !== null;
  return {
    state: t(STATE_KEY[barState]),
    hint: erred
      ? t("file.htmlRunHintScriptError", { message: scriptError })
      : hintKey && t(hintKey),
    dot: erred ? "bg-warning" : DOT_CLASS[barState],
    testState: barState,
  };
}

export function HtmlScriptPreviewBar({
  frame,
  freeze = null,
}: {
  frame: ScriptFrameState;
  /** 评论时的冻结状态；不在评论时为 null。 */
  freeze?: CommentFreeze | null;
}) {
  const { t } = useTranslation("editor");
  const { barState, runScripts, session } = frame;
  const failed = barState === SCRIPT_BAR_STATE.FAILED;
  const running = barState === SCRIPT_BAR_STATE.RUNNING;
  const { state, hint, dot, testState } = barText(t, frame, freeze);
  return (
    <div
      data-testid="html-preview-bar"
      data-state={testState}
      className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-surface-elevated px-3 text-caption text-fg-muted"
    >
      <span className="flex shrink-0 items-center gap-1.5 text-fg-secondary">
        <span aria-hidden className={`h-2 w-2 rounded-full ${dot}`} />
        {state}
      </span>
      {hint && <span aria-hidden>·</span>}
      <span
        data-testid="html-preview-bar-hint"
        className="min-w-0 flex-1 truncate"
        title={failed && session.errorCode ? session.errorCode : (hint ?? undefined)}
      >
        {hint}
      </span>
      {failed && (
        <button
          type="button"
          data-testid="html-preview-retry"
          className={`${BAR_BUTTON_CLASS} border border-line`}
          onClick={session.reload}
        >
          {t("file.htmlRunRetry")}
        </button>
      )}
      {runScripts && !failed && <NetworkMenu frame={frame} />}
      {running && (
        <button
          type="button"
          data-testid="html-preview-rerun"
          title={t("file.htmlRunRerun")}
          aria-label={t("file.htmlRunRerun")}
          className={ICON_BUTTON_CLASS}
          onClick={frame.rerun}
        >
          <RotateCw size={13} />
        </button>
      )}
      {runScripts && <span aria-hidden className="h-4 w-px shrink-0 bg-line" />}
      <span className="flex shrink-0 items-center gap-1.5">
        {t("file.htmlRunToggle")}
        <span data-testid="html-preview-run-toggle" className="contents">
          <Switch
            size="sm"
            animated
            checked={runScripts}
            ariaLabel={t("file.htmlRunToggle")}
            onChange={frame.setRunScripts}
          />
        </span>
      </span>
    </div>
  );
}
