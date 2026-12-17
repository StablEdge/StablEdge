document.querySelector("#invoke").addEventListener("click", async () => {
  const response = await window.stabledgePlugin.worker.invoke(
    { worker_id: "main" },
    "example.echo",
    { value: document.querySelector("#value").value },
  );
  document.querySelector("#result").textContent = JSON.stringify(response.output, null, 2);
  await window.stabledgePlugin.context.publish({ result: response.output });
});
