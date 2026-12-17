const hint = document.querySelector("#hint");
const result = document.querySelector("#result");
const cancel = document.querySelector("#cancel");
const PROGRESS_EVENT = "worker.progress";
let activeRequest;

function invoke(target) {
  // invokeCancelable 先给 request_id：进度事件和 cancel 都按它认这次调用。
  return window.stabledgePlugin.worker.invokeCancelable(target, "ocr.recognize", {
    text_hint: hint.value,
  });
}

window.stabledgePlugin.events.on(PROGRESS_EVENT, (event) => {
  if (!activeRequest || event?.request_id !== activeRequest) return;
  const percent = Math.round(event.progress * 100);
  result.textContent = `识别中… ${percent}% ${event.message ?? ""}`;
});

document.querySelector("#recognize").addEventListener("click", async () => {
  cancel.disabled = false;
  result.textContent = "识别中…";
  try {
    let response;
    let engine = "global-service";
    let call = invoke({ service_id: "com.stabledge.ocr" });
    activeRequest = call.request_id;
    try {
      response = await call.result;
    } catch {
      engine = "plugin-fallback-no-model";
      call = invoke({ worker_id: "ocr_fallback" });
      activeRequest = call.request_id;
      response = await call.result;
    }
    result.textContent = JSON.stringify({ engine, ...response.output }, null, 2);
    await window.stabledgePlugin.context.publish({ engine, result: response.output });
  } catch (error) {
    result.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    cancel.disabled = true;
    activeRequest = undefined;
  }
});

cancel.addEventListener("click", async () => {
  if (activeRequest) await window.stabledgePlugin.worker.cancel(activeRequest);
});
