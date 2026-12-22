(async () => {
  const state = document.querySelector("#state");
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    const port = Number(options?.port) || 37841;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("插件端口无效");
    const service = typeof magpie.service === "string" && magpie.service
      ? magpie.service
      : `http://127.0.0.1:${port}/`;
    const target = new URL("ui", service.endsWith("/") ? service : `${service}/`);
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error("本地服务地址无效");
    location.replace(target.href);
  } catch (error) {
    state.textContent = `无法连接本地字幕服务：${error.message || error}`;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "重新连接 · Retry";
    retry.addEventListener("click", () => location.reload());
    state.insertAdjacentElement("afterend", retry);
  }
})();
