import { useCallback, useEffect, useRef, useState } from "react";

/** 切换模式前弹窗确认放弃进行中的 harness；卸载或重复弹出时，未决的确认按取消处理。 */
export function useModeAbandonConfirm() {
  const [open, setOpen] = useState(false);
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  useEffect(
    () => () => {
      resolverRef.current?.(false);
      resolverRef.current = null;
    },
    [],
  );

  const confirm = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        resolverRef.current?.(false);
        resolverRef.current = resolve;
        setOpen(true);
      }),
    [],
  );

  const resolve = useCallback((confirmed: boolean) => {
    const pending = resolverRef.current;
    resolverRef.current = null;
    setOpen(false);
    pending?.(confirmed);
  }, []);

  return { open, confirm, resolve };
}
