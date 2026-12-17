import { useModelStore } from "../../stores/modelStore";

const CATALOG_READY = "ready";

/**
 * 订阅「模型目录由非 ready 变为 ready」的边沿：启动期凭据租约装好后目录才拿得到，此前因目录未就绪
 * 停下的投递据此补投。ready → ready 的重复刷新不回调。返回取消订阅函数。
 */
export function onModelCatalogReady(handler: () => void): () => void {
  let previous = useModelStore.getState().catalogStatus;
  return useModelStore.subscribe((state) => {
    const current = state.catalogStatus;
    if (current === previous) return;
    const becameReady = current === CATALOG_READY;
    previous = current;
    if (becameReady) handler();
  });
}
