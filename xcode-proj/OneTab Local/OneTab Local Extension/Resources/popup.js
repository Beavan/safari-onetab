const api = globalThis.browser || globalThis.chrome;

let currentWindowId = null;
let busy = false;

function showFeedback(text) {
  const el = document.getElementById("popFeedback");
  el.textContent = text;
  el.classList.toggle("show", Boolean(text));
}

function setButtonsBusy(isBusy) {
  busy = isBusy;
  document.querySelectorAll("button").forEach(btn => {
    if (isBusy) {
      btn.dataset.prevDisabled = btn.disabled ? "1" : "0";
      btn.disabled = true;
    } else if (btn.dataset.prevDisabled !== undefined) {
      btn.disabled = btn.dataset.prevDisabled === "1";
      delete btn.dataset.prevDisabled;
    }
  });
}

async function refreshState() {
  try {
    const state = await api.runtime.sendMessage({ type: "get-popup-state" });
    if (!state) return;

    currentWindowId = state.windowId ?? null;
    document.getElementById("popStat").textContent = `${state.totalTabs} 页 · ${state.totalGroups} 组`;

    const c = state.counts || {};
    document.getElementById("countWindow").textContent = `${c.window ?? 0} 个`;
    document.getElementById("countOthers").textContent = `${c.others ?? 0} 个`;
    document.getElementById("countRight").textContent = `${c.right ?? 0} 个`;
    document.getElementById("countAll").textContent = `${c.all ?? 0} 个`;

    document.getElementById("btnWindow").disabled = !(c.window > 0);
    document.getElementById("btnCurrent").disabled = !(c.current > 0);
    document.getElementById("btnOthers").disabled = !(c.others > 0);
    document.getElementById("btnRight").disabled = !(c.right > 0);
    document.getElementById("btnAll").disabled = !(c.all > 0);
  } catch (err) {
    document.getElementById("popStat").textContent = "读取失败";
    showFeedback("无法获取状态：" + err.message);
  }
}

document.getElementById("btnOpen").addEventListener("click", async () => {
  if (busy) return;
  setButtonsBusy(true);
  try {
    await api.runtime.sendMessage({ type: "open-onetab", windowId: currentWindowId });
    window.close();
  } catch (err) {
    setButtonsBusy(false);
    showFeedback("打开失败：" + err.message);
  }
});

document.querySelectorAll(".pop-item[data-mode]").forEach(btn => {
  btn.addEventListener("click", async () => {
    if (busy || btn.disabled) return;
    const mode = btn.dataset.mode;
    setButtonsBusy(true);
    try {
      const res = await api.runtime.sendMessage({
        type: "collect",
        mode,
        windowId: currentWindowId
      });

      if (mode === "window" || mode === "all" || mode === "current") {
        window.close();
        return;
      }

      setButtonsBusy(false);
      await refreshState();
      showFeedback(res?.collected ? `已收纳 ${res.collected} 个标签页` : "没有可收纳的标签页");
    } catch (err) {
      setButtonsBusy(false);
      showFeedback("收纳失败：" + err.message);
    }
  });
});

refreshState();
