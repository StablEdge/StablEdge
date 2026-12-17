/**
 * 截图结果的去处：本窗口里挂载着的主输入框各自登记成「收图目标」，结果交给其中
 * 可见且最近获得过焦点的那个（分屏时就是用户刚才在打字的那栏）。
 *
 * 结果到达时一个可用的输入框都没有（窗口刚从托盘唤起、输入框还没渲染）：先存着，
 * 有输入框登记或获得焦点时再交出去；超过 {@link SCREENSHOT_INBOX_TTL_MS} 就丢弃。
 */
import { SCREENSHOT_INBOX_TTL_MS } from "./constants";

export interface IncomingScreenshot {
  /** PNG 原始字节。 */
  bytes: Uint8Array;
  autoSend: boolean;
  receivedAt: number;
}

export interface ScreenshotTarget {
  isAvailable: () => boolean;
  /** 最近一次获得焦点的时间戳；从没聚焦过为 0。 */
  lastFocusAt: () => number;
  deliver: (shot: IncomingScreenshot) => void;
}

const targets = new Set<ScreenshotTarget>();
let queue: IncomingScreenshot[] = [];

function pickTarget(): ScreenshotTarget | null {
  let best: ScreenshotTarget | null = null;
  for (const target of targets) {
    if (!target.isAvailable()) continue;
    if (!best || target.lastFocusAt() > best.lastFocusAt()) best = target;
  }
  return best;
}

/** 有可用输入框就把排着的结果按到达顺序全交出去。 */
export function flushScreenshotInbox(now: number = Date.now()): void {
  queue = queue.filter((shot) => now - shot.receivedAt <= SCREENSHOT_INBOX_TTL_MS);
  if (queue.length === 0) return;
  const target = pickTarget();
  if (!target) return;
  const pending = queue;
  queue = [];
  for (const shot of pending) target.deliver(shot);
}

export function enqueueScreenshot(shot: IncomingScreenshot): void {
  queue.push(shot);
  flushScreenshotInbox(shot.receivedAt);
}

export function registerScreenshotTarget(target: ScreenshotTarget): () => void {
  targets.add(target);
  flushScreenshotInbox();
  return () => {
    targets.delete(target);
  };
}

export function resetScreenshotInboxForTest(): void {
  targets.clear();
  queue = [];
}
