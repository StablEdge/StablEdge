/**
 * jsdom 没有 DataTransfer，也不实现 `document.execCommand("copy")`。按 Chromium 的行为补最小实现：
 * execCommand("copy") 在 `target` 上派发一次可冒泡、可取消的 copy 事件，事件带一个空剪贴板。
 * 用来测「借 execCommand 触发 copy、在捕获阶段写剪贴板」的复制函数，以及之后谁还能看到这次事件。
 */
const COPY_COMMAND = "copy";
const FILES_TYPE = "Files";

export class FakeDataTransfer {
  private readonly data = new Map<string, string>();
  private readonly files: File[] = [];
  readonly items = {
    add: (file: File) => {
      this.files.push(file);
    },
  };
  get types(): string[] {
    return [...this.data.keys(), ...(this.files.length > 0 ? [FILES_TYPE] : [])];
  }
  setData(type: string, value: string): void {
    this.data.set(type, value);
  }
  getData(type: string): string {
    return this.data.get(type) ?? "";
  }
  clearData(type?: string): void {
    if (type === undefined) this.data.clear();
    else this.data.delete(type);
  }
}

export interface CopyCommandStub {
  /** 最近一次 copy 事件的剪贴板；没派发过为 null。 */
  lastData: () => FakeDataTransfer | null;
  lastEvent: () => Event | null;
  restore: () => void;
}

/** 替换 document.execCommand：只认 "copy"，其余命令返回 false。 */
export function stubCopyCommand(target: () => EventTarget = () => document.body): CopyCommandStub {
  let data: FakeDataTransfer | null = null;
  let event: Event | null = null;
  const own = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    writable: true,
    value: (command: string) => {
      if (command !== COPY_COMMAND) return false;
      data = new FakeDataTransfer();
      event = new Event(COPY_COMMAND, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      target().dispatchEvent(event);
      return true;
    },
  });
  return {
    lastData: () => data,
    lastEvent: () => event,
    restore: () => {
      if (own) Object.defineProperty(document, "execCommand", own);
      else Reflect.deleteProperty(document, "execCommand");
    },
  };
}
