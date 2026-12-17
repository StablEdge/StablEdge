/**
 * 插件 pc.* 因用户介入暂停后，挂在该工具卡下方的「继续」卡片（Q312 乙）。
 *
 * - 挂载时问宿主 `plugin_control_status`：expired（含 Worker 未运行、拿不到答复）置灰不可点。
 * - 点击调 `plugin_control_resume`；宿主校验卡片归属与对话空闲后让插件恢复执行，返回常量拼好的
 *   正文，这里以 `plugin_resume` 系统轮发出，模型不会当成用户说的话。
 * - 卡片只显示清洗过的步号与动作名，插件 output 里的其它文本一概不显示。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CirclePause, Play } from "../../shared/ui/icons";
import { CMD } from "../../platform/commands";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { DecisionCard, DecisionOutcomeRow, type DecisionStatus } from "../chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../chat/surface/chatSurfaceStyles";
import { sendSystemTurn } from "../peer-inbox/deliveryLoop";
import {
  PLUGIN_CARD_STATE,
  PLUGIN_CONTROL_THREAD_BUSY,
  PLUGIN_RESUME_VIEW,
  SYSTEM_ORIGIN_PLUGIN_RESUME,
  type PluginResumeView,
} from "./constants";
import type { PausedControl } from "./pausedControl";

const HINT_KEY: Record<PluginResumeView, string> = {
  [PLUGIN_RESUME_VIEW.CHECKING]: "pluginResume.checking",
  [PLUGIN_RESUME_VIEW.ACTIVE]: "pluginResume.paused",
  [PLUGIN_RESUME_VIEW.RESUMING]: "pluginResume.resuming",
  [PLUGIN_RESUME_VIEW.RESUMED]: "pluginResume.resumed",
  [PLUGIN_RESUME_VIEW.BUSY]: "pluginResume.busy",
  [PLUGIN_RESUME_VIEW.EXPIRED]: "pluginResume.expired",
};

/**
 * 卡头状态标签读统一状态表（统一卡片 S6）：查状态、可继续、提交中、对话忙都还在等用户，
 * 一律「待确认」；底栏左侧那句提示仍按细分状态说清楚。
 */
const DECISION_STATUS_OF: Record<PluginResumeView, DecisionStatus> = {
  [PLUGIN_RESUME_VIEW.CHECKING]: "waiting",
  [PLUGIN_RESUME_VIEW.ACTIVE]: "waiting",
  [PLUGIN_RESUME_VIEW.RESUMING]: "waiting",
  [PLUGIN_RESUME_VIEW.RESUMED]: "resumed",
  [PLUGIN_RESUME_VIEW.BUSY]: "waiting",
  [PLUGIN_RESUME_VIEW.EXPIRED]: "expired",
};

/** 这几种状态下按钮可点：卡片有效、或上次因对话忙没继续成（卡片仍有效）。 */
const CLICKABLE = new Set<PluginResumeView>([PLUGIN_RESUME_VIEW.ACTIVE, PLUGIN_RESUME_VIEW.BUSY]);

export function PluginResumeCard({
  control,
  threadId,
}: {
  control: PausedControl;
  threadId: string;
}) {
  const { t } = useTranslation("chat");
  const [view, setView] = useState<PluginResumeView>(PLUGIN_RESUME_VIEW.CHECKING);

  useEffect(() => {
    let alive = true;
    invokeCmd(CMD.PLUGIN_CONTROL_STATUS, { cardId: control.cardId })
      .then((status) => {
        if (!alive) return;
        setView(
          status.state === PLUGIN_CARD_STATE.ACTIVE
            ? PLUGIN_RESUME_VIEW.ACTIVE
            : PLUGIN_RESUME_VIEW.EXPIRED,
        );
      })
      .catch((error: unknown) => {
        logger.warn("plugin_control_status failed:", error);
        if (alive) setView(PLUGIN_RESUME_VIEW.EXPIRED);
      });
    return () => {
      alive = false;
    };
  }, [control.cardId]);

  const resume = async () => {
    setView(PLUGIN_RESUME_VIEW.RESUMING);
    try {
      const result = await invokeCmd(CMD.PLUGIN_CONTROL_RESUME, {
        threadId,
        cardId: control.cardId,
      });
      // 插件已恢复执行、卡片已消耗；系统轮发不出去也不能再点（同一张卡只能继续一次）。
      setView(PLUGIN_RESUME_VIEW.RESUMED);
      const sent = await sendSystemTurn(threadId, {
        content: result.content,
        systemOrigin: SYSTEM_ORIGIN_PLUGIN_RESUME,
      });
      if (sent.kind === "rejected" || sent.kind === "timeout") {
        logger.warn("plugin_resume system turn not delivered:", sent);
      }
    } catch (error) {
      const busy = CommandError.is(error) && error.code === PLUGIN_CONTROL_THREAD_BUSY;
      if (!busy) logger.warn("plugin_control_resume failed:", error);
      setView(busy ? PLUGIN_RESUME_VIEW.BUSY : PLUGIN_RESUME_VIEW.EXPIRED);
    }
  };

  const detail = [
    control.step !== null ? t("pluginResume.step", { step: control.step }) : "",
    control.action ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
  const clickable = CLICKABLE.has(view);
  const title = t("pluginResume.title");
  const summary = detail || undefined;
  // 续跑成功后整张卡收成一行结局，不再出底栏（UIUX 11-17 定）。
  if (view === PLUGIN_RESUME_VIEW.RESUMED) {
    return (
      <DecisionOutcomeRow
        testId="plugin-resume-card"
        className="mt-1.5"
        status={DECISION_STATUS_OF[view]}
        title={title}
        summary={summary}
      />
    );
  }
  // 紧凑版：只有卡头一行加底栏一行，提示放底栏左侧，不放正文。
  return (
    <DecisionCard
      testId="plugin-resume-card"
      dataState={view}
      className="mt-1.5"
      icon={<CirclePause size={CHAT_BLOCK_ICON_SIZE} />}
      title={title}
      summary={summary}
      status={DECISION_STATUS_OF[view]}
      footerHint={t(HINT_KEY[view])}
      actions={
        // 不可继续时不渲染按钮（只留说明）；提交中保留按钮并禁用。
        clickable || view === PLUGIN_RESUME_VIEW.RESUMING ? (
          <button
            type="button"
            data-testid="plugin-resume-button"
            className={CHAT_BUTTON_PRIMARY_CLASS}
            disabled={!clickable}
            onClick={() => void resume()}
          >
            <Play size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
            {t("pluginResume.continue")}
          </button>
        ) : undefined
      }
    />
  );
}
