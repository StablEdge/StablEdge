import { useEffect, useRef, useState, type CSSProperties } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useDesktopNotificationActivation } from "../desktop-notification/useDesktopNotificationActivation";
import { useReportDisplayedThreads } from "../desktop-notification/displayedThreadsReport";
import {
  ISLAND_SIZE_METRICS,
  parseIslandSizeName,
  PREF_KEY_ISLAND_SIZE,
  PREF_KEY_ISLAND_THREAD,
} from "./islandPrefs";
import { useIslandStore, type IslandLayout } from "./islandStore";
import { expandIsland, ISLAND_COLLAPSE_ANIM_MS } from "./islandController";
import { revealIslandNotification } from "./islandThreadActions";
import { useIslandAutoCollapse } from "./islandAutoCollapse";
import { useIslandHintBar, type IslandHint } from "./islandHint";
import { IslandHintBar } from "./IslandHintBar";
import { IslandOrb } from "./IslandOrb";
import { IslandCapsule } from "./IslandCapsule";
import "./island.css";

/**
 * 收起时把胶囊多留 [`ISLAND_COLLAPSE_ANIM_MS`] 毫秒，让它在原尺寸窗口里播完退出动画
 * ——控制器同步等同样长的时间才让宿主缩窗口，两边必须用同一个常量。
 */
function useCollapsingCapsule(layout: IslandLayout): boolean {
  const [collapsing, setCollapsing] = useState(false);
  const previous = useRef(layout);

  useEffect(() => {
    const wasCapsule = previous.current === "capsule";
    previous.current = layout;
    if (!wasCapsule || layout !== "orb") return undefined;
    setCollapsing(true);
    const timer = setTimeout(() => setCollapsing(false), ISLAND_COLLAPSE_ANIM_MS);
    return () => clearTimeout(timer);
  }, [layout]);

  return collapsing;
}

/**
 * 实际渲染的提示：提示超时（`hint` 变空）到宿主缩完窗口、布局切回 orb 之间，继续渲染上一条。
 * 提前撤掉的话 hint 布局里只剩小球，左侧摆法下它会从窗口右端跳到左端再跳回来。
 */
function useShownHint(hint: IslandHint | null, layout: IslandLayout): IslandHint | null {
  const [last, setLast] = useState(hint);
  if (hint && hint !== last) setLast(hint);
  if (layout !== "hint") return null;
  return hint ?? last;
}

const NO_SHOWN_THREADS: readonly string[] = [];

/**
 * 岛形态的渲染根：代替 `AppLayout`。窗口本身已被宿主缩成小球 / 胶囊尺寸，这里只按
 * `layout` 渲染对应内容；根背景透明，圆角与阴影由各自组件画。
 *
 * - `<html data-app-form="island">` 供全局样式关掉工作区形态的背景层；
 * - 小球与胶囊的尺寸由「岛尺寸」偏好经 CSS 变量下发，与宿主拿到的窗口尺寸同一张表；
 * - 系统通知点击：目标是岛列表里的对话 → 切过去并展开胶囊（不出岛）；别的对话 → 回工作区看；
 * - 任务栏固定图标 / Dock / 托盘被点（宿主 `island_reveal_requested`）→ 展开胶囊；
 * - 胶囊失焦自动收回小球（可在设置里关，固定后不收起，见 `islandAutoCollapse.ts`）；
 * - 收起后有新回复 / 待处理项：从小球旁边滑出提示条（见 `islandHint.ts`）；
 * - agent 请求打开工作区浏览器标签在岛里无处落地，忽略并记日志（agent 浏览器本就 headless）。
 */
export function IslandShell() {
  const layout = useIslandStore((s) => s.layout);
  const hintSide = useIslandStore((s) => s.hintSide);
  const threadId = useUiPreferences((s) => s.values[PREF_KEY_ISLAND_THREAD] || null);
  const sizeName = parseIslandSizeName(useUiPreferences((s) => s.values[PREF_KEY_ISLAND_SIZE]));
  const metrics = ISLAND_SIZE_METRICS[sizeName];
  const collapsing = useCollapsingCapsule(layout);
  useIslandAutoCollapse(layout);
  const shownHint = useShownHint(useIslandHintBar(layout, threadId), layout);
  // 只有展开的胶囊在展示岛对话；小球 / 提示条上报空，完成通知照常弹。
  useReportDisplayedThreads(layout === "capsule" && threadId ? [threadId] : NO_SHOWN_THREADS);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.appForm = "island";
    return () => {
      delete root.dataset.appForm;
    };
  }, []);

  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.BROWSER_TOOL_OPEN_REQUESTED, (event) => {
      logger.info("island: ignore browser_tool_open_requested", event.payload);
    });
    return () => void off.then((unlisten) => unlisten());
  }, []);

  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.ISLAND_REVEAL_REQUESTED, () => void expandIsland());
    return () => void off.then((unlisten) => unlisten());
  }, []);

  useDesktopNotificationActivation(revealIslandNotification);

  return (
    <div
      className="sd-island-root"
      data-layout={layout}
      data-hint-side={layout === "capsule" ? undefined : hintSide}
      style={
        {
          "--sd-island-orb-ball": `${metrics.ball}px`,
          "--sd-island-orb-window": `${metrics.orb}px`,
        } as CSSProperties
      }
    >
      {/* 收起过程中两者同时在场：小球已经就位，胶囊盖在上面淡出。顺序即层级。 */}
      {layout === "orb" || layout === "hint" ? <IslandOrb /> : null}
      {shownHint ? <IslandHintBar hint={shownHint} /> : null}
      {layout === "capsule" || collapsing ? (
        <IslandCapsule threadId={threadId} collapsing={collapsing} />
      ) : null}
    </div>
  );
}
