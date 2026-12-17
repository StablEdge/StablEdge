import { getRingContextWindow, useModelStore } from "../modelStore";

export function getRequestContextWindow(modelKey: string): number {
  return getRingContextWindow(useModelStore.getState().models, modelKey);
}
