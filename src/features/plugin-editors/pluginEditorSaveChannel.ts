/**
 * 插件编辑器标签的保存通道：宿主不持有插件正文，「保存」只能转交给插件自己写回。
 *
 * 编辑器主体挂载 surface 后按 instanceId 登记一个请求函数（向 iframe 推送
 * `editor.save_requested`），`save(path)` 遇到插件标签时经这里转交。本模块不依赖任何 store，
 * `stores/editorFileActions` 引用它不会形成循环。
 *
 * 离开确认框的「保存」需要知道结果：bridge 在 `editor.save_document` 写完（或失败）时经
 * `settlePluginEditorSave` 回报，`requestPluginEditorSaveAndWait` 据此决定是否继续切走。
 */
type SaveRequester = () => void;
type SaveWaiter = (ok: boolean) => void;

const requesters = new Map<string, SaveRequester>();
const waiters = new Map<string, Set<SaveWaiter>>();

export function registerPluginEditorSaveRequester(
  instanceId: string,
  requester: SaveRequester,
): () => void {
  requesters.set(instanceId, requester);
  return () => {
    if (requesters.get(instanceId) === requester) requesters.delete(instanceId);
  };
}

/** 返回是否已转交；实例未就绪（会话未打开或已关闭）时返回 false。 */
export function requestPluginEditorSave(instanceId: string | null): boolean {
  if (!instanceId) return false;
  const requester = requesters.get(instanceId);
  if (!requester) return false;
  requester();
  return true;
}

/** bridge 回报一次写回的结果（成功 = 最后一片落盘；失败 = 宿主拒绝或写盘出错）。 */
export function settlePluginEditorSave(instanceId: string, ok: boolean): void {
  const pending = waiters.get(instanceId);
  if (!pending) return;
  waiters.delete(instanceId);
  for (const resolve of pending) resolve(ok);
}

/**
 * 转交保存并等结果；插件没响应（没实现 `onSaveRequested` 或卡住）时到 `timeoutMs` 按失败处理，
 * 调用方留在原标签，不丢修改。
 */
export function requestPluginEditorSaveAndWait(
  instanceId: string | null,
  timeoutMs: number,
): Promise<boolean> {
  if (!instanceId || !requesters.has(instanceId)) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const set = waiters.get(instanceId) ?? new Set<SaveWaiter>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done: SaveWaiter = (ok) => {
      if (timer) clearTimeout(timer);
      set.delete(done);
      resolve(ok);
    };
    set.add(done);
    waiters.set(instanceId, set);
    timer = setTimeout(() => done(false), timeoutMs);
    requestPluginEditorSave(instanceId);
  });
}
