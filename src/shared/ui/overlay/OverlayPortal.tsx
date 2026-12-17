import { FloatingPortal } from "@floating-ui/react";
import type { ReactNode } from "react";

export interface OverlayPortalProps {
  children: ReactNode;
  root?: HTMLElement | null;
  id?: string;
}

/** 统一把非模态弹层挂到 body（或调用方指定的 portal root）。 */
export function OverlayPortal({ children, root, id }: OverlayPortalProps) {
  return (
    <FloatingPortal root={root} id={id}>
      {children}
    </FloatingPortal>
  );
}
