import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { OfficeDirector } from "./officeDirector";
import type { DirectorInput, DirectorSnapshot } from "./officeDirectorTypes";
import { prefersReducedMotion } from "./roleMood";

const EMPTY: DirectorSnapshot = {};
const noSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY;

/**
 * 每间办公室一个调度器：挂载时建、卸载时停；输入的内容变了才交给它。
 * 调度器在 effect 里建，严格模式下重挂载拿到的是新的那个。
 */
export function useOfficeDirector(input: DirectorInput) {
  const [director, setDirector] = useState<OfficeDirector | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const key = JSON.stringify(input);

  useEffect(() => {
    const next = new OfficeDirector(!prefersReducedMotion());
    setDirector(next);
    return () => next.dispose();
  }, []);

  useEffect(() => {
    director?.update(latest.current);
  }, [director, key]);

  const snapshot = useSyncExternalStore(
    director?.subscribe ?? noSubscribe,
    director?.getSnapshot ?? emptySnapshot,
  );
  return { director, snapshot };
}
