import type { ChatState } from "../../stores/chatState";
import { cardVersion } from "../../stores/segmentFacts";
import type { DecisionDelta } from "./bridgeDecisions";

/** 每次订阅只比较换过引用的表，队列只存 id；绝不能把上一帧的 chat/store 留到定时器。 */
export class NotifyChanges {
  readonly dirty = new Set<string>();
  readonly listed = new Map<string, ChatState["threads"][number]>();
  readonly decisions = new Map<string, DecisionDelta["added"][number] | null>();
  all = false;

  index(threads: ChatState["threads"]) {
    const previous = new Set(this.listed.keys());
    for (const thread of threads) {
      if (!previous.delete(thread.id)) this.dirty.add(thread.id);
      this.listed.set(thread.id, thread);
    }
    for (const id of previous) {
      this.listed.delete(id);
      this.dirty.add(id);
    }
  }

  mark(next: ChatState, prev: ChatState) {
    if (next.threads !== prev.threads) this.index(next.threads);
    const markCards = (id: string) => {
      const a = next.segmentsByThread[id] ?? next.renderPagesByThread[id]?.segments;
      const b = prev.segmentsByThread[id] ?? prev.renderPagesByThread[id]?.segments;
      if (a !== b && (!a || !b || cardVersion(a) !== cardVersion(b))) this.dirty.add(id);
    };
    changes(next.segmentsByThread, prev.segmentsByThread, markCards);
    changes(next.renderPagesByThread, prev.renderPagesByThread, markCards);
    changes(next.streamingByThread, prev.streamingByThread, (id) => {
      const current = next.streamingByThread[id];
      const prior = prev.streamingByThread[id];
      if (!current || !prior || current.streamId !== prior.streamId) this.dirty.add(id);
    });
    changes(next.errorNoticeByThread, prev.errorNoticeByThread, (id) => this.dirty.add(id));
  }

  clear() {
    this.dirty.clear();
    this.decisions.clear();
    this.all = false;
  }
}

function changes<T>(a: Record<string, T>, b: Record<string, T>, mark: (id: string) => void) {
  if (a === b) return;
  for (const id of Object.keys(a)) if (a[id] !== b[id]) mark(id);
  for (const id of Object.keys(b)) if (!Object.hasOwn(a, id)) mark(id);
}
