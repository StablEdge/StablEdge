/**
 * 岛的动作：进岛 / 出岛 / 展开收起 / 选工作目录 / 记锚点。岛内新建 / 切换 / 删除对话见
 * `islandThreadActions.ts`（它依赖本模块，反过来不行）。
 *
 * 全部是模块级函数而不是 hook：小球点击、胶囊按钮、系统通知激活、设置页都要调，
 * 且互相之间靠 `useIslandStore.transitioning` 串行——形态切换是宿主窗口几何操作，
 * 两次并发会把保存的工作区几何覆盖成小球尺寸。
 *
 * 进岛流程：
 * 1. 工作目录：偏好里的 uuid 必须仍在项目列表中，否则先弹 `IslandSetupDialog`；
 * 2. 岛对话：偏好里的 threadId 必须存在且属于岛工作区，否则回到岛列表里的第一条，
 *    一条都没有才新建；结果回写并登记进岛列表（见 `islandRoster.ts`）；
 * 3. 隐藏内嵌浏览器子视图（OS 级 HWND，CSS 盖不住）；
 * 4. 宿主 `window_set_form(island, anchor, size)` 缩成小球，成功后切渲染根。
 *
 * 衔接（本模块与 `island.css` 共同保证，改一处要看另一处）：宿主改窗口几何与 React
 * 换渲染根不在同一拍上，中间那一两帧旧界面会被裁在新尺寸的窗口里。所以形态切换全程
 * 由 `beginFormSwap` / `endFormSwap` 把整棵树藏起来；岛内布局切换则按方向排序——
 * 展开先撑窗口再挂胶囊，收起先播完胶囊退出动画再缩窗口。
 *
 * 岛对话可以有多条（胶囊头部的切换器），但「当前」只有一条，仍是 `island.threadId`：
 * 本模块只负责进岛时把它解析出来；失焦收起、提示条、通知上报都读这个偏好，所以切换只需
 * 回写它。岛列表本身（来源标记 `island.threadIds`）见 `islandRoster.ts`；新建 / 切换 /
 * 删除见 `islandThreadActions.ts`。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { pickDirectoryPath } from "../../platform/dialog";
import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { acquireOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { PREF_KEY_ACTIVE_PAGE } from "../../components/Layout/layoutPrefs";
import type { AppForm, HintSide, IslandLayout, WindowFormState } from "../../generated/commands";
import {
  islandSizeSpec,
  PREF_KEY_ISLAND_ANCHOR,
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_WORKSPACE,
  readIslandPrefs,
  serializeIslandAnchor,
} from "./islandPrefs";
import { useIslandStore } from "./islandStore";
import { adoptIslandThread, readIslandThreadIds, selectIslandThreads } from "./islandRoster";

/** 岛工作区在项目列表里的默认名字（用户可在侧栏改）。 */
export const ISLAND_PROJECT_NAME = "岛";

function prefs() {
  return readIslandPrefs(useUiPreferences.getState().values);
}

/** 岛工作区仍然有效（已登记且未被删除）时返回 uuid。 */
export function resolveIslandWorkspaceUuid(): string | null {
  const uuid = prefs().workspaceUuid;
  if (!uuid) return null;
  const known = useWorkspaceStore.getState().state?.workspaces ?? [];
  return known.some((w) => w.uuid === uuid) ? uuid : null;
}

/**
 * 岛对话 id：偏好里的那条仍存在且属于岛工作区就沿用；否则回到岛列表里的第一条，
 * 一条都没有才新建。结果回写并登记进岛列表（旧版单值偏好就在这里种进列表）。
 * 返回 `null` 表示岛工作区尚未设置。
 */
export function resolveIslandThreadId(): string | null {
  const workspaceUuid = resolveIslandWorkspaceUuid();
  if (!workspaceUuid) return null;
  const chat = useChatStore.getState();
  const wanted = prefs().threadId;
  const existing = wanted ? chat.threads.find((t) => t.id === wanted) : undefined;
  if (existing && (existing.workspaceUuid ?? null) === workspaceUuid) {
    return adoptIslandThread(existing.id);
  }
  const fallback = selectIslandThreads(chat.threads, readIslandThreadIds(), workspaceUuid)[0];
  return adoptIslandThread(fallback?.id ?? chat.createThread(workspaceUuid));
}

/** 收起动画时长；必须与 `island.css` 的 `sd-island-capsule-out` 一致。 */
export const ISLAND_COLLAPSE_ANIM_MS = 150;

/** 提示条宽度（逻辑像素）；必须与宿主 `window_form::geometry::HINT_WIDTH` 一致。 */
export const ISLAND_HINT_BAR_WIDTH = 240;

/**
 * 在宿主改几何之前预判提示条摆哪一侧（与 `geometry::place_hint` 同一判据：左边放得下就左边）。
 *
 * 宿主先把窗口撑宽、前端后换布局；右侧摆法下窗口向右长，若这时小球还按 orb 布局靠右，就会向右跳一下。
 * 预先把朝向写进 store，小球就能提前贴到该贴的边（orb 尺寸窗口里靠左靠右看起来一样）。
 * 这里用 CSS 像素近似，最终以宿主返回的 `hintSide` 为准。
 */
export function predictHintSide(): HintSide {
  if (typeof window === "undefined") return "left";
  const availLeft = (window.screen as Screen & { availLeft?: number }).availLeft ?? 0;
  const anchorX = window.screenX + window.outerWidth;
  return anchorX - (window.outerWidth + ISLAND_HINT_BAR_WIDTH) >= availLeft ? "left" : "right";
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 背景层跟着形态走：岛形态透明（窗口只剩小球 / 胶囊），工作区形态恢复底色。 */
function syncAppFormAttribute(form: AppForm): void {
  const root = document.documentElement;
  if (form === "island") root.dataset.appForm = "island";
  else delete root.dataset.appForm;
}

/** `endFormSwap` 的兜底定时器；必须能被下一次切换取消，否则会在新的空档期里提前放出来。 */
let swapRevealTimer: ReturnType<typeof setTimeout> | null = null;

/** 形态切换开始：整棵树先藏起来（见模块文档「衔接」）。 */
function beginFormSwap(next: AppForm): void {
  if (swapRevealTimer !== null) clearTimeout(swapRevealTimer);
  swapRevealTimer = null;
  document.documentElement.dataset.islandSwap = "";
  syncAppFormAttribute(next);
}

/** 形态切换结束：等新的渲染根提交并绘制完再放出来。 */
function endFormSwap(): void {
  // rAF 先到就把兜底定时器一并撤掉：留着的话它会在下一次切换的空档期里提前放出来。
  const reveal = () => {
    if (swapRevealTimer !== null) clearTimeout(swapRevealTimer);
    swapRevealTimer = null;
    delete document.documentElement.dataset.islandSwap;
  };
  // 兜底：窗口不可见时 rAF 不会回调，绝不能把界面永久藏起来。
  swapRevealTimer = setTimeout(reveal, 400);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => requestAnimationFrame(reveal));
  } else {
    reveal();
  }
}

function applyFormState(state: WindowFormState): void {
  const island = useIslandStore.getState();
  island.setForm(state.form);
  island.setLayout(state.layout);
  island.setHintSide(state.hintSide);
  if (state.anchor) {
    useUiPreferences.getState().set(PREF_KEY_ISLAND_ANCHOR, serializeIslandAnchor(state.anchor));
  }
}

async function guarded(task: () => Promise<void>): Promise<void> {
  const island = useIslandStore.getState();
  if (island.transitioning) return;
  island.setTransitioning(true);
  try {
    await task();
  } finally {
    useIslandStore.getState().setTransitioning(false);
  }
}

/** 岛形态期间浏览器的让位凭据：进岛时取，出岛（或进岛失败）时放，重复放只生效一次。 */
let releaseIslandAvoidance: () => void = () => undefined;

/** 进岛。工作目录未设置时只打开设置对话框（对话框完成后会再次调用本函数）。 */
export async function enterIsland(): Promise<void> {
  if (useIslandStore.getState().form === "island") return;
  if (!resolveIslandWorkspaceUuid()) {
    useIslandStore.getState().setSetupOpen(true);
    return;
  }
  await guarded(async () => {
    useIslandStore.getState().setPinned(false);
    const threadId = resolveIslandThreadId();
    if (threadId) useChatStore.getState().switchThread(threadId);
    releaseIslandAvoidance = acquireOverlayBrowserAvoidance();
    const { anchor, size } = prefs();
    beginFormSwap("island");
    try {
      const state = await invokeCmd(CMD.WINDOW_SET_FORM, {
        request: { form: "island", anchor, size: islandSizeSpec(size) },
      });
      applyFormState(state);
    } catch (e) {
      releaseIslandAvoidance();
      syncAppFormAttribute("workspace");
      logger.error("enter island failed:", e);
    } finally {
      endFormSwap();
    }
  });
}

/** 出岛：宿主还原工作区几何，再切回 `AppLayout`；AppLayout 重挂后恢复浏览器子视图。 */
export async function exitIsland(): Promise<void> {
  if (useIslandStore.getState().form !== "island") return;
  await guarded(async () => {
    useIslandStore.getState().setPinned(false);
    beginFormSwap("workspace");
    try {
      const state = await invokeCmd(CMD.WINDOW_SET_FORM, { request: { form: "workspace" } });
      applyFormState(state);
    } catch (e) {
      logger.error("exit island failed:", e);
      // 宿主失败也不能把用户困在小球里：前端强制回工作区渲染。
      useIslandStore.getState().setForm("workspace");
    } finally {
      // 交给下一帧：让 AppLayout 先完成重挂，浏览器 HWND 才有正确的父容器几何。
      setTimeout(releaseIslandAvoidance, 0);
      endFormSwap();
    }
  });
}

/** 出岛并让工作区停在聊天页（通知激活等需要"回去看对话"的场景）。 */
export async function exitIslandToChat(): Promise<void> {
  useUiPreferences.getState().set(PREF_KEY_ACTIVE_PAGE, "chat");
  await exitIsland();
}

/**
 * 岛内布局：小球 ↔ 胶囊 ↔ 提示条。两个方向的顺序不同，都是为了不让窗口边缘裁到正在变化的内容：
 * - 展开：先让宿主把窗口撑到胶囊尺寸，再挂胶囊（胶囊自带从右下角生长的进入动画）；
 * - 收起：先撤掉窗口级毛玻璃（胶囊背景是系统 Acrylic，CSS 淡出压不住它），再切回小球
 *   ——小球锚在窗口右下角，位置不动——让胶囊在原尺寸窗口里播完退出动画，最后才把窗口
 *   缩回小球尺寸。从提示条（hint）缩回不做这两步，等宿主改完几何再切布局：提示条在右侧时
 *   小球贴窗口左边，提前换成 orb 布局（小球靠右）会在窗口缩小前横跳一下。
 */
export async function setIslandLayout(layout: IslandLayout): Promise<void> {
  const island = useIslandStore.getState();
  if (island.form !== "island" || island.layout === layout) return;
  const previous = island.layout;
  await guarded(async () => {
    const collapsing = layout === "orb";
    const fromCapsule = previous === "capsule";
    // 收起 = 回到「用完就走」的待命态：固定不复用，下次展开需要重新固定。
    if (collapsing) useIslandStore.getState().setPinned(false);
    if (layout === "hint") useIslandStore.getState().setHintSide(predictHintSide());
    if (collapsing && fromCapsule) {
      await invokeCmd(CMD.WINDOW_SET_ISLAND_BACKDROP, { enabled: false }).catch(() => {});
      useIslandStore.getState().setLayout("orb");
      await delay(ISLAND_COLLAPSE_ANIM_MS);
    }
    try {
      const state = await invokeCmd(CMD.WINDOW_SET_ISLAND_LAYOUT, { layout });
      applyFormState(state);
    } catch (e) {
      useIslandStore.getState().setLayout(previous);
      if (fromCapsule) {
        void invokeCmd(CMD.WINDOW_SET_ISLAND_BACKDROP, { enabled: true }).catch(() => {});
      }
      logger.error("set island layout failed:", e);
    }
  });
}

export const expandIsland = () => setIslandLayout("capsule");
export const collapseIsland = () => setIslandLayout("orb");

/** 拖拽结束后把小球的新位置写进偏好。 */
export async function persistIslandAnchor(): Promise<void> {
  try {
    const state = await invokeCmd(CMD.WINDOW_GET_FORM);
    if (state.form === "island") applyFormState(state);
  } catch (e) {
    logger.warn("read island anchor failed:", e);
  }
}

/** 拖拽期间轮询锚点的间隔 / 认为"停稳"所需的连续相同次数 / 最长等待次数。 */
const DRAG_SETTLE_POLL_MS = 250;
const DRAG_SETTLE_STABLE_POLLS = 6;
const DRAG_SETTLE_MAX_POLLS = 120;

/**
 * 原生窗口拖拽（`window_start_dragging`）接管鼠标后 WebView 收不到 pointerup，
 * 只能轮询宿主里的位置：连续 1.5s 不再变化即认为松手，把锚点写进偏好。
 */
export async function settleIslandAnchorAfterDrag(): Promise<void> {
  let last: string | null = null;
  let stable = 0;
  for (let i = 0; i < DRAG_SETTLE_MAX_POLLS; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, DRAG_SETTLE_POLL_MS));
    if (useIslandStore.getState().form !== "island") return;
    const state = await invokeCmd(CMD.WINDOW_GET_FORM).catch(() => null);
    const key = state?.anchor ? `${state.anchor.x},${state.anchor.y}` : null;
    if (key === last) {
      stable += 1;
      if (stable >= DRAG_SETTLE_STABLE_POLLS) break;
    } else {
      stable = 0;
      last = key;
    }
  }
  await persistIslandAnchor();
}

function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const last = trimmed.split(/[\\/]/).pop();
  return last && last.length > 0 ? last : ISLAND_PROJECT_NAME;
}

/**
 * 选一个目录作为岛的工作目录：登记为项目并写偏好。返回是否选择成功（取消为 `false`）。
 * 已登记过同一路径时直接复用该项目，不重复登记。
 */
export async function chooseIslandWorkspace(title: string): Promise<boolean> {
  const path = await pickDirectoryPath({ title });
  if (!path) return false;
  const workspace = useWorkspaceStore.getState();
  const existing = workspace.state?.workspaces.find((w) => w.path === path);
  const project = existing ?? (await workspace.registerProject(path, folderName(path)));
  const previousUuid = prefs().workspaceUuid;
  const prefStore = useUiPreferences.getState();
  prefStore.set(PREF_KEY_ISLAND_WORKSPACE, project.uuid);
  // 换了工作目录，旧的岛对话不再属于它：清掉，下次进岛新建。
  if (project.uuid !== previousUuid) prefStore.set(PREF_KEY_ISLAND_THREAD, "");
  return true;
}
