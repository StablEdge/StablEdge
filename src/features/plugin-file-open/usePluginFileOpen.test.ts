import { afterEach, describe, expect, it } from "vitest";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

describe("pluginFileOpenStore", () => {
  afterEach(() => usePluginFileOpenStore.setState({ queue: [] }));

  it("queues opened packages in order without duplicates", () => {
    const store = usePluginFileOpenStore.getState();
    store.enqueue(["C:\\a.seplugin", "C:\\b.seplugin", "C:\\a.seplugin", ""]);
    expect(usePluginFileOpenStore.getState().queue).toEqual(["C:\\a.seplugin", "C:\\b.seplugin"]);

    store.dequeue();
    expect(usePluginFileOpenStore.getState().queue).toEqual(["C:\\b.seplugin"]);
  });

  it("keeps only the most recent packages", () => {
    const paths = Array.from({ length: 12 }, (_, index) => `C:\\p${index}.seplugin`);
    usePluginFileOpenStore.getState().enqueue(paths);
    const queue = usePluginFileOpenStore.getState().queue;
    expect(queue).toHaveLength(8);
    expect(queue[0]).toBe("C:\\p4.seplugin");
  });
});
