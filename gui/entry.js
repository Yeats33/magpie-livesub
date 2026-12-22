function withTimeout(promise, timeoutMs, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout after ${timeoutMs} ms`)), timeoutMs))
  ]);
}

function showFailure(message) {
  const state = document.querySelector("#state");
  state.textContent = `无法连接本地字幕服务 · Unable to connect to the local caption service: ${message}`;
  if (document.querySelector("#retry")) return;
  const retry = document.createElement("button");
  retry.id = "retry";
  retry.type = "button";
  retry.textContent = "重新连接 · Retry";
  retry.addEventListener("click", () => location.reload());
  state.insertAdjacentElement("afterend", retry);
}

(async () => {
  try {
    if (typeof magpie === "undefined") throw new Error("Magpie bridge is unavailable");
    if (typeof magpie.onAction === "function") magpie.onAction(() => {});
    await withTimeout(Promise.resolve(magpie.ready), 10000, "magpie.ready");
    const options = typeof magpie.options?.get === "function"
      ? await withTimeout(magpie.options.get(), 5000, "magpie.options.get")
      : {};
    const port = Number(options?.port) || 37841;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("插件端口无效 · Invalid plugin port");
    const service = typeof magpie.service === "string" && magpie.service
      ? magpie.service
      : `http://127.0.0.1:${port}/`;
    const target = new URL("ui", service.endsWith("/") ? service : `${service}/`);
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error("本地服务地址无效 · Invalid local service URL");
    setTimeout(() => {
      if (document.querySelector("#state")) showFailure("服务页面未在 6 秒内响应 · service page did not respond within 6 seconds");
    }, 6000);
    location.replace(target.href);
  } catch (error) {
    showFailure(error?.message || String(error));
  }
})();
