const api = globalThis.browser || globalThis.chrome;
const STORAGE_KEY = "onetab_groups_v1";
let allGroups = [];

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

function fmtTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

async function load() {
  const data = await api.storage.local.get(STORAGE_KEY);
  allGroups = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  render();
}

async function save(groups) {
  allGroups = groups;
  await api.storage.local.set({ [STORAGE_KEY]: groups });
  render();
}

function parseImportText(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every(g => g && Array.isArray(g.tabs))) {
        return { mode: "groups", groups: parsed };
      }
    } catch {}
  }
  const seen = new Set();
  const tabs = [];
  for (const raw of trimmed.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const md = line.match(/^(?:[-*]\s+)?\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    let url = "", title = "";
    if (md) {
      title = md[1].trim();
      url = md[2].trim();
    } else if (line.includes("|")) {
      const [left, right] = line.split("|", 2).map(s => s.trim());
      if (/^https?:\/\//.test(left)) { url = left; title = right || left; }
    } else {
      const m = line.match(/https?:\/\/\S+/);
      if (m) { url = m[0].replace(/[)>.,;]+$/, ""); title = url; }
    }
    if (url && !seen.has(url)) {
      seen.add(url);
      tabs.push({ title: title || url, url });
    }
  }
  return { mode: "tabs", tabs };
}

function render() {
  const q = document.getElementById("search").value.trim().toLowerCase();
  const totalTabs = allGroups.reduce((a, g) => a + (g.tabs || []).length, 0);
  document.getElementById("stats").textContent = `${totalTabs} 个标签页 · ${allGroups.length} 组`;

  const list = document.getElementById("list");
  const filtered = allGroups.map(g => {
    const indexed = (g.tabs || []).map((t, i) => ({ ...t, _idx: i }));
    if (!q) return { ...g, _tabs: indexed };
    const titleHit = (g.title || "").toLowerCase().includes(q);
    return {
      ...g,
      _tabs: indexed.filter(t =>
        titleHit || (t.title || "").toLowerCase().includes(q) || (t.url || "").toLowerCase().includes(q)
      )
    };
  }).filter(g => g._tabs.length > 0);

  if (!filtered.length) {
    list.innerHTML = `<div class="empty">${q ? "没有匹配的标签页" : "暂无已收纳的标签页 — 点击 Safari 工具栏中的 OneTab 图标即可一键收纳"}</div>`;
    return;
  }

  list.innerHTML = filtered.map(g => `
    <section class="group" data-gid="${esc(g.id)}">
      <div class="group-head">
        <div class="group-meta">
          <span class="group-count">${g._tabs.length} 个标签页</span>
          ${g.title ? `<span class="group-title">${esc(g.title)}</span>` : ""}
          ${g.locked ? `<span class="locked-badge">已锁定</span>` : ""}
          <span class="group-time">${esc(fmtTime(g.createdAt))}</span>
        </div>
        <div class="group-actions">
          <button data-act="restore">恢复全部</button>
          <button data-act="rename">命名</button>
          <button data-act="lock">${g.locked ? "解锁" : "锁定"}</button>
          <button class="danger" data-act="del-group">删除全部</button>
        </div>
      </div>
      <ul class="tabs">
        ${g._tabs.map(t => `
          <li class="tab" data-idx="${t._idx}">
            <button class="tab-del" title="移除" data-act="del-tab">&times;</button>
            <a class="tab-link" href="${esc(t.url)}" data-act="open-tab">
              <span class="tab-title">${esc(t.title || t.url)}</span>
              <span class="tab-host">${esc(hostOf(t.url))}</span>
            </a>
          </li>
        `).join("")}
      </ul>
    </section>
  `).join("");
}

document.getElementById("search").addEventListener("input", render);

document.getElementById("list").addEventListener("click", async e => {
  const target = e.target.closest("[data-act]");
  if (!target) return;
  const act = target.dataset.act;
  const gid = target.closest(".group")?.dataset.gid;
  const gIdx = allGroups.findIndex(g => g.id === gid);
  if (gIdx === -1) return;
  const group = allGroups[gIdx];

  if (act === "open-tab") {
    e.preventDefault();
    const tIdx = Number(target.closest(".tab").dataset.idx);
    const tab = group.tabs[tIdx];
    if (!tab) return;
    const keepInList = e.metaKey || e.ctrlKey || group.locked;
    await api.tabs.create({ url: tab.url, active: !(e.metaKey || e.ctrlKey) });
    if (!keepInList) {
      const next = structuredClone(allGroups);
      next[gIdx].tabs.splice(tIdx, 1);
      if (next[gIdx].tabs.length === 0) next.splice(gIdx, 1);
      await save(next);
    }
  } else if (act === "del-tab") {
    const tIdx = Number(target.closest(".tab").dataset.idx);
    const next = structuredClone(allGroups);
    next[gIdx].tabs.splice(tIdx, 1);
    if (next[gIdx].tabs.length === 0) next.splice(gIdx, 1);
    await save(next);
  } else if (act === "restore") {
    const urls = group.tabs.map(t => t.url);
    for (const url of urls) {
      await api.tabs.create({ url, active: false });
    }
    if (!group.locked) {
      const next = structuredClone(allGroups);
      next.splice(gIdx, 1);
      await save(next);
    }
    toast(`已恢复 ${urls.length} 个标签页`);
  } else if (act === "rename") {
    const name = prompt("给这组标签页命名：", group.title || "");
    if (name === null) return;
    const next = structuredClone(allGroups);
    next[gIdx].title = name.trim();
    await save(next);
  } else if (act === "lock") {
    const next = structuredClone(allGroups);
    next[gIdx].locked = !next[gIdx].locked;
    await save(next);
  } else if (act === "del-group") {
    if (group.locked && !confirm("该分组已锁定，确定要删除吗？")) return;
    if (!group.locked && group.tabs.length > 1 && !confirm(`确定删除这 ${group.tabs.length} 个标签页吗？`)) return;
    const next = structuredClone(allGroups);
    next.splice(gIdx, 1);
    await save(next);
    toast("已删除分组");
  }
});

async function triggerCollect(allWindows) {
  try {
    const res = await api.runtime.sendMessage({ type: "collect", allWindows });
    toast(res?.collected ? `已收纳 ${res.collected} 个标签页` : "当前没有可收纳的标签页");
  } catch (err) {
    toast("收纳失败：" + err.message);
  }
}

document.getElementById("btnCollect").onclick = () => triggerCollect(false);
document.getElementById("btnCollectAll").onclick = () => triggerCollect(true);

document.getElementById("btnExport").onclick = async () => {
  const lines = [];
  for (const g of allGroups) {
    const title = g.title || `标签页组 (${fmtTime(g.createdAt)})`;
    lines.push(`## ${title} (${g.tabs.length})`);
    for (const t of g.tabs) {
      const safeTitle = (t.title || t.url).replace(/[\[\]]/g, m => "\\" + m);
      lines.push(`- [${safeTitle}](${t.url})`);
    }
    lines.push("");
  }
  const md = lines.join("\n").trim();
  if (!md) { toast("列表为空"); return; }
  await navigator.clipboard.writeText(md);
  toast("已复制 Markdown 到剪贴板");
};

document.getElementById("btnBackup").onclick = () => {
  const blob = new Blob([JSON.stringify(allGroups, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `onetab-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

const dlg = document.getElementById("importDlg");
document.getElementById("btnImport").onclick = () => { document.getElementById("importText").value = ""; dlg.showModal(); };
document.getElementById("importCancel").onclick = () => dlg.close();
document.getElementById("importSubmit").onclick = async () => {
  const parsed = parseImportText(document.getElementById("importText").value);
  if (parsed.mode === "groups") {
    await save([...parsed.groups, ...allGroups]);
    dlg.close();
    toast(`已导入 ${parsed.groups.length} 个分组`);
    return;
  }
  if (!parsed.tabs.length) { toast("未识别到有效链接"); return; }
  const group = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    title: "导入的链接",
    createdAt: Date.now(),
    locked: false,
    tabs: parsed.tabs
  };
  await save([group, ...allGroups]);
  dlg.close();
  toast(`已导入 ${parsed.tabs.length} 个链接`);
};

api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[STORAGE_KEY]) {
    allGroups = Array.isArray(changes[STORAGE_KEY].newValue) ? changes[STORAGE_KEY].newValue : [];
    render();
  }
});

load();
