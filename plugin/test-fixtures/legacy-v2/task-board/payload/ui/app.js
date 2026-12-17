const context = document.querySelector("#context");
const form = document.querySelector("#add-form");
const titleInput = document.querySelector("#task-title");
const taskList = document.querySelector("#task-list");
const empty = document.querySelector("#empty");
const summary = document.querySelector("#summary");
const output = document.querySelector("#output");
let tasks = [];

function normalizedTask(input) {
  return {
    id: typeof input.id === "string" ? input.id : crypto.randomUUID(),
    title: String(input.title ?? "")
      .trim()
      .slice(0, 120),
    completed: input.completed === true,
  };
}

async function persist() {
  await window.stabledgePlugin.storage.set("tasks", tasks);
  await window.stabledgePlugin.context.publish({
    kind: "task-board",
    tasks,
    totals: {
      all: tasks.length,
      completed: tasks.filter((task) => task.completed).length,
    },
    available_actions: {
      add_task: { payload: { title: "string" } },
      set_completed: { payload: { id: "task id", completed: "boolean" } },
      remove_task: { payload: { id: "task id" } },
      clear_completed: { payload: {} },
    },
  });
}

function render() {
  taskList.replaceChildren(
    ...tasks.map((task) => {
      const item = document.createElement("li");
      item.classList.toggle("completed", task.completed);
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = task.completed;
      checkbox.addEventListener("change", async () => {
        task.completed = checkbox.checked;
        render();
        await persist();
      });
      const label = document.createElement("span");
      label.textContent = task.title;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "删除";
      remove.addEventListener("click", async () => {
        tasks = tasks.filter((value) => value.id !== task.id);
        render();
        await persist();
      });
      item.append(checkbox, label, remove);
      return item;
    }),
  );
  empty.hidden = tasks.length > 0;
  const completed = tasks.filter((task) => task.completed).length;
  summary.textContent = `${tasks.length} 项任务 · ${completed} 项完成`;
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  context.textContent = `${host.placement} · ${host.theme}`;
  const stored = await window.stabledgePlugin.storage.get("tasks");
  tasks = Array.isArray(stored) ? stored.map(normalizedTask).filter((task) => task.title) : [];
  render();
  await persist();
}
if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", initialize, { once: true });

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = titleInput.value.trim();
  if (!title) return;
  tasks.push(normalizedTask({ title }));
  titleInput.value = "";
  render();
  await persist();
});

window.stabledgePlugin.events.on("agent.custom", (event) => {
  const action = event?.event;
  const payload = event?.payload ?? {};
  if (action === "add_task" && typeof payload.title === "string") {
    const task = normalizedTask(payload);
    if (task.title) tasks.push(task);
  } else if (action === "set_completed" && typeof payload.id === "string") {
    const task = tasks.find((value) => value.id === payload.id);
    if (task) task.completed = payload.completed === true;
  } else if (action === "remove_task" && typeof payload.id === "string") {
    tasks = tasks.filter((value) => value.id !== payload.id);
  } else if (action === "clear_completed") {
    tasks = tasks.filter((task) => !task.completed);
  } else {
    output.textContent = `忽略未知操作：${String(action)}`;
    return;
  }
  render();
  void persist();
  output.textContent = `Agent 已执行：${action}`;
});
