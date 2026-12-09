const api = globalThis.browser || globalThis.chrome;
const STORAGE_KEY = "onetab_groups_v1";
const SETTINGS_KEY = "onetab_settings_v1";
let allGroups = [];
let settings = { keepOnOpen: false };
let undoSnapshot = null;

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function cloneGroups(groups) {
  return JSON.parse(JSON.stringify(groups));
}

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
function toast(msg, { undoGroups = null } = {}) {
  const el = document.getElementById("toast");
  undoSnapshot = undoGroups ? cloneGroups(undoGroups) : null;
  if (undoSnapshot) {
    el.innerHTML = `<span>${esc(msg)}</span><button type="button" class="toast-undo" id="toastUndoBtn">撤销</button>`;
    document.getElementById("toastUndoBtn").addEventListener("click", async () => {
      const snapshot = undoSnapshot;
      undoSnapshot = null;
      el.classList.remove("show");
      clearTimeout(toastTimer);
      if (snapshot && await save(snapshot)) {
        toast("已撤销删除");
      }
    }, { once: true });
  } else {
    el.textContent = msg;
  }
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
    undoSnapshot = null;
  }, undoSnapshot ? 6000 : 2600);
}

function shouldKeepEmptyGroup(group) {
  return Boolean(group && (group.locked || (group.title && group.title.trim())));
}

function normalizeGroups(groups) {
  if (!Array.isArray(groups)) return [];
  return groups.map(g => ({
    id: g && g.id ? String(g.id) : makeId(),
    title: typeof g?.title === "string" ? g.title : "",
    createdAt: g?.createdAt || Date.now(),
    locked: Boolean(g?.locked),
    tabs: Array.isArray(g?.tabs) ? g.tabs : []
  }));
}

function normalizeSettings(raw) {
  return {
    keepOnOpen: Boolean(raw && raw.keepOnOpen)
  };
}

function syncSettingsUI() {
  const el = document.getElementById("optKeepOnOpen");
  if (el) el.checked = Boolean(settings.keepOnOpen);
}

async function load() {
  try {
    const data = await api.storage.local.get([STORAGE_KEY, SETTINGS_KEY]);
    allGroups = normalizeGroups(data[STORAGE_KEY]);
    settings = normalizeSettings(data[SETTINGS_KEY]);
    syncSettingsUI();
    render();
  } catch (err) {
    console.error("[OneTab Local] load failed:", err);
    toast("读取数据失败：" + (err?.message || "请重新打开 OneTab 页面"));
  }
}

async function safeLocalSet(key, value) {
  try {
    await api.storage.local.set({ [key]: value });
  } catch (err) {
    // Workaround for Safari WebKit storage.local.set() false "Exceeded storage quota" when shrinking a key
    const msg = String(err?.message || err || "");
    if (/quota/i.test(msg) && api.storage.local.remove) {
      await api.storage.local.remove(key);
      await api.storage.local.set({ [key]: value });
      return;
    }
    throw err;
  }
}

async function saveSettings(nextSettings) {
  const normalized = normalizeSettings(nextSettings);
  let bgErr = null;
  try {
    if (api.runtime?.sendMessage) {
      const res = await api.runtime.sendMessage({ type: "save-settings", settings: normalized });
      if (res && res.ok) {
        settings = normalized;
        syncSettingsUI();
        return true;
      }
    }
  } catch (err) {
    bgErr = err;
  }

  try {
    await safeLocalSet(SETTINGS_KEY, normalized);
    settings = normalized;
    syncSettingsUI();
    return true;
  } catch (err) {
    console.error("[OneTab Local] saveSettings failed:", bgErr, err);
    syncSettingsUI();
    toast("保存设置失败：" + (err?.message || bgErr?.message || "请重试"));
    return false;
  }
}

async function save(groups) {
  const normalized = normalizeGroups(groups);
  let bgErr = null;
  try {
    if (api.runtime?.sendMessage) {
      const res = await api.runtime.sendMessage({ type: "save-groups", groups: normalized });
      if (res && res.ok) {
        allGroups = normalized;
        render();
        return true;
      }
    }
  } catch (err) {
    bgErr = err;
  }

  try {
    await safeLocalSet(STORAGE_KEY, normalized);
    allGroups = normalized;
    render();
    return true;
  } catch (err) {
    console.error("[OneTab Local] save failed:", bgErr, err);
    toast("保存失败：" + (err?.message || bgErr?.message || "请重新打开 OneTab 页面"));
    return false;
  }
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

function createGroup(groups, title) {
  const next = cloneGroups(groups);
  const group = {
    id: makeId(),
    title: (title || "").trim() || "新建分组",
    createdAt: Date.now(),
    locked: false,
    tabs: []
  };
  next.unshift(group);
  return { groups: next, group };
}

function deleteTabAt(groups, gid, tIdx) {
  const next = cloneGroups(groups);
  const gIdx = next.findIndex(g => String(g.id) === String(gid));
  if (gIdx === -1) return null;
  const group = next[gIdx];
  if (group.locked) return null;
  if (!Number.isInteger(tIdx) || tIdx < 0 || tIdx >= (group.tabs || []).length) return null;

  group.tabs.splice(tIdx, 1);
  if (group.tabs.length === 0 && !shouldKeepEmptyGroup(group)) {
    next.splice(gIdx, 1);
  }
  return next;
}

function deleteGroupById(groups, gid) {
  const next = cloneGroups(groups);
  const gIdx = next.findIndex(g => String(g.id) === String(gid));
  if (gIdx === -1) return null;
  next.splice(gIdx, 1);
  return next;
}

function renameTabAt(groups, gid, tIdx, newTitle) {
  const next = cloneGroups(groups);
  const gIdx = next.findIndex(g => String(g.id) === String(gid));
  if (gIdx === -1) return null;
  const group = next[gIdx];
  if (!Number.isInteger(tIdx) || tIdx < 0 || tIdx >= (group.tabs || []).length) return null;

  const trimmed = (newTitle || "").trim();
  group.tabs[tIdx].title = trimmed || group.tabs[tIdx].url;
  return next;
}

function moveTab(groups, { srcGid, srcIdx, dstGid, insertIdx }) {
  const next = cloneGroups(groups);
  const srcGroupIdx = next.findIndex(g => String(g.id) === String(srcGid));
  const dstGroupIdx = next.findIndex(g => String(g.id) === String(dstGid));
  if (srcGroupIdx === -1 || dstGroupIdx === -1) return null;

  const srcGroup = next[srcGroupIdx];
  const dstGroup = next[dstGroupIdx];
  if (!Number.isInteger(srcIdx) || srcIdx < 0 || srcIdx >= srcGroup.tabs.length) return null;

  const clampedInsert = Math.max(0, Math.min(insertIdx, dstGroup.tabs.length));
  if (String(srcGid) === String(dstGid)) {
    if (clampedInsert === srcIdx || clampedInsert === srcIdx + 1) return null;
    const [moved] = srcGroup.tabs.splice(srcIdx, 1);
    const targetIdx = clampedInsert > srcIdx ? clampedInsert - 1 : clampedInsert;
    srcGroup.tabs.splice(targetIdx, 0, moved);
    return { groups: next, movedCrossGroup: false };
  }

  if (srcGroup.locked) {
    return { blockedLocked: true };
  }
  const [moved] = srcGroup.tabs.splice(srcIdx, 1);
  dstGroup.tabs.splice(clampedInsert, 0, moved);
  if (srcGroup.tabs.length === 0 && !shouldKeepEmptyGroup(srcGroup)) {
    next.splice(srcGroupIdx, 1);
  }
  return { groups: next, movedCrossGroup: true };
}

function render() {
  const q = document.getElementById("search").value.trim().toLowerCase();
  const totalTabs = allGroups.reduce((a, g) => a + (g.tabs || []).length, 0);
  document.getElementById("stats").textContent = `${totalTabs} 个标签页 · ${allGroups.length} 组`;

  const list = document.getElementById("list");
  const filtered = allGroups.map(g => {
    const indexed = (g.tabs || []).map((t, i) => ({ ...t, _idx: i }));
    if (!q) return { ...g, _tabs: indexed, _visible: true };
    const titleHit = (g.title || "").toLowerCase().includes(q);
    const matchedTabs = indexed.filter(t =>
      titleHit || (t.title || "").toLowerCase().includes(q) || (t.url || "").toLowerCase().includes(q)
    );
    return { ...g, _tabs: matchedTabs, _visible: titleHit || matchedTabs.length > 0 };
  }).filter(g => g._visible);

  if (!filtered.length) {
    list.innerHTML = `<div class="empty">${q ? "没有匹配的标签页或分组" : "暂无已收纳的标签页 — 点击 Safari 工具栏中的 OneTab 图标即可收纳，或点上方「新建分组」"}</div>`;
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
          ${g._tabs.length > 0 ? `<button type="button" data-act="restore">恢复全部</button>` : ""}
          <button type="button" data-act="rename">命名</button>
          <button type="button" data-act="lock">${g.locked ? "解锁" : "锁定"}</button>
          <button type="button" class="danger" data-act="del-group">${g._tabs.length > 0 ? "删除全部" : "删除分组"}</button>
        </div>
      </div>
      ${g._tabs.length > 0 ? `
        <ul class="tabs">
          ${g._tabs.map(t => `
            <li class="tab" data-idx="${t._idx}" draggable="true">
              <span class="tab-handle" title="拖动排序或移至其他分组" aria-hidden="true">⋮⋮</span>
              <button type="button" class="tab-del${g.locked ? " is-locked" : ""}" title="${g.locked ? "分组已锁定，解锁后可移除" : "移除"}" data-act="del-tab" draggable="false">&times;</button>
              <a class="tab-link" href="${esc(t.url)}" data-act="open-tab" draggable="false">
                <span class="tab-title">${esc(t.title || t.url)}</span>
                <span class="tab-host">${esc(hostOf(t.url))}</span>
              </a>
              <button type="button" class="tab-edit" title="重命名标签页" data-act="rename-tab" draggable="false">改名</button>
            </li>
          `).join("")}
        </ul>
      ` : `<div class="empty-group-drop">暂无标签页 — 可将其他分组的标签页拖到这里</div>`}
    </section>
  `).join("");
}

// In-page dialogs (Safari extension pages can silently block window.prompt / window.confirm)
const groupDlg = document.getElementById("groupDlg");
const groupForm = document.getElementById("groupForm");
const groupDlgTitle = document.getElementById("groupDlgTitle");
const groupNameInput = document.getElementById("groupNameInput");
let groupDlgResolve = null;

function openNameDialog({ title, initialValue = "", placeholder = "" }) {
  return new Promise(resolve => {
    groupDlgResolve = resolve;
    groupDlgTitle.textContent = title;
    groupNameInput.value = initialValue;
    if (placeholder) groupNameInput.placeholder = placeholder;
    if (groupDlg.open) groupDlg.close();
    groupDlg.showModal();
    requestAnimationFrame(() => {
      groupNameInput.focus();
      groupNameInput.select();
    });
  });
}

function closeNameDialog(value) {
  const resolve = groupDlgResolve;
  groupDlgResolve = null;
  if (groupDlg.open) groupDlg.close();
  if (resolve) resolve(value);
}

groupForm.addEventListener("submit", e => {
  e.preventDefault();
  closeNameDialog(groupNameInput.value);
});
document.getElementById("groupCancel").addEventListener("click", () => closeNameDialog(null));
groupDlg.addEventListener("cancel", () => closeNameDialog(null));
groupDlg.addEventListener("close", () => {
  if (groupDlgResolve) closeNameDialog(null);
});

const listEl = document.getElementById("list");
let dragState = null;
let dropInfo = null;
let dragDisabledTab = null;

function clearDropIndicators() {
  listEl.querySelectorAll(".drop-before, .drop-after, .drop-target").forEach(el => {
    el.classList.remove("drop-before", "drop-after", "drop-target");
  });
}

function eventEl(e) {
  return e.target instanceof Element ? e.target : e.target?.parentElement || null;
}

// Prevent tiny trackpad movement on row action buttons from turning click into drag
listEl.addEventListener("pointerdown", e => {
  const el = eventEl(e);
  if (el?.closest(".tab-del, .tab-edit")) {
    const tabEl = el.closest("li.tab");
    if (tabEl) {
      tabEl.draggable = false;
      dragDisabledTab = tabEl;
    }
  }
});

window.addEventListener("pointerup", () => {
  if (dragDisabledTab) {
    dragDisabledTab.draggable = true;
    dragDisabledTab = null;
  }
});

listEl.addEventListener("dragstart", e => {
  const el = eventEl(e);
  if (!el || el.closest(".tab-del, .tab-edit")) {
    e.preventDefault();
    return;
  }
  const tabEl = el.closest("li.tab");
  const groupEl = tabEl?.closest("section.group");
  if (!tabEl || !groupEl) return;

  dragState = {
    srcGid: groupEl.dataset.gid,
    srcIdx: Number(tabEl.dataset.idx),
    el: tabEl
  };
  dropInfo = null;

  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", JSON.stringify({ gid: dragState.srcGid, idx: dragState.srcIdx }));
  requestAnimationFrame(() => {
    if (dragState?.el === tabEl) tabEl.classList.add("dragging");
  });
});

listEl.addEventListener("dragover", e => {
  if (!dragState) return;
  const el = eventEl(e);
  const groupEl = el?.closest("section.group");
  if (!groupEl) {
    clearDropIndicators();
    dropInfo = null;
    return;
  }

  e.preventDefault();
  e.dataTransfer.dropEffect = "move";

  const dstGid = groupEl.dataset.gid;
  const dstGroup = allGroups.find(g => String(g.id) === String(dstGid));
  if (!dstGroup) return;

  clearDropIndicators();
  if (String(dstGid) !== String(dragState.srcGid)) {
    groupEl.classList.add("drop-target");
  }

  const tabEl = el.closest("li.tab");
  let insertIdx;
  if (tabEl) {
    const rect = tabEl.getBoundingClientRect();
    const isAfter = e.clientY >= rect.top + rect.height / 2;
    const tabIdx = Number(tabEl.dataset.idx);
    insertIdx = isAfter ? tabIdx + 1 : tabIdx;
    tabEl.classList.add(isAfter ? "drop-after" : "drop-before");
  } else {
    const headEl = groupEl.querySelector(".group-head");
    const tabsInDom = groupEl.querySelectorAll("li.tab");
    const inHeader = headEl && e.clientY <= headEl.getBoundingClientRect().bottom;
    if (inHeader) {
      insertIdx = 0;
      if (tabsInDom.length > 0) tabsInDom[0].classList.add("drop-before");
    } else {
      insertIdx = dstGroup.tabs.length;
      if (tabsInDom.length > 0) tabsInDom[tabsInDom.length - 1].classList.add("drop-after");
    }
  }

  dropInfo = { dstGid, insertIdx };
});

listEl.addEventListener("dragleave", e => {
  if (!dragState) return;
  if (!e.relatedTarget || !listEl.contains(e.relatedTarget)) {
    clearDropIndicators();
    dropInfo = null;
  }
});

listEl.addEventListener("drop", async e => {
  if (!dragState) return;
  e.preventDefault();

  const src = dragState;
  const target = dropInfo;
  if (src.el) src.el.classList.remove("dragging");
  clearDropIndicators();
  dragState = null;
  dropInfo = null;

  if (!target) return;
  const result = moveTab(allGroups, {
    srcGid: src.srcGid,
    srcIdx: src.srcIdx,
    dstGid: target.dstGid,
    insertIdx: target.insertIdx
  });
  if (!result) return;
  if (result.blockedLocked) {
    toast("该分组已锁定，请先点击「解锁」后再移出标签页");
    return;
  }

  const ok = await save(result.groups);
  if (ok && result.movedCrossGroup) {
    toast("已移动到目标分组");
  }
});

listEl.addEventListener("dragend", () => {
  if (dragState?.el) dragState.el.classList.remove("dragging");
  clearDropIndicators();
  dragState = null;
  dropInfo = null;
});

document.getElementById("search").addEventListener("input", render);

document.getElementById("optKeepOnOpen").addEventListener("change", async e => {
  const enabled = Boolean(e.target.checked);
  if (await saveSettings({ ...settings, keepOnOpen: enabled })) {
    toast(enabled ? "已开启：打开标签页后保留记录" : "已关闭：打开标签页后自动移除");
  }
});

listEl.addEventListener("click", async e => {
  try {
    const el = eventEl(e);
    const target = el?.closest("[data-act]");
    if (!target) return;
    const act = target.dataset.act;
    const gid = target.closest(".group")?.dataset.gid;
    const gIdx = allGroups.findIndex(g => String(g.id) === String(gid));
    if (gIdx === -1) return;
    const group = allGroups[gIdx];

    if (act === "open-tab") {
      e.preventDefault();
      const tIdx = Number(target.closest(".tab").dataset.idx);
      const tab = group.tabs[tIdx];
      if (!tab) return;
      const keepInList = settings.keepOnOpen || e.metaKey || e.ctrlKey || group.locked;
      await api.tabs.create({ url: tab.url, active: !(e.metaKey || e.ctrlKey) });
      if (!keepInList) {
        const next = deleteTabAt(allGroups, gid, tIdx);
        if (next) await save(next);
      }
    } else if (act === "rename-tab") {
      e.preventDefault();
      e.stopPropagation();
      const tIdx = Number(target.closest(".tab").dataset.idx);
      const tab = group.tabs[tIdx];
      if (!tab) return;
      const name = await openNameDialog({
        title: "重命名标签页",
        initialValue: tab.title || tab.url,
        placeholder: "输入标签页标题（留空恢复为网址）"
      });
      if (name === null) return;
      const next = renameTabAt(allGroups, gid, tIdx, name);
      if (next && await save(next)) {
        toast("已重命名标签页");
      }
    } else if (act === "del-tab") {
      e.preventDefault();
      e.stopPropagation();
      if (group.locked) {
        toast("该分组已锁定，请先点击「解锁」后再移除标签页");
        return;
      }
      const prev = cloneGroups(allGroups);
      const tIdx = Number(target.closest(".tab").dataset.idx);
      const next = deleteTabAt(allGroups, gid, tIdx);
      if (next && await save(next)) {
        toast("已移除标签页", { undoGroups: prev });
      }
    } else if (act === "restore") {
      const urls = group.tabs.map(t => t.url);
      for (const url of urls) {
        await api.tabs.create({ url, active: false });
      }
      if (!group.locked && !settings.keepOnOpen) {
        const next = shouldKeepEmptyGroup(group)
          ? cloneGroups(allGroups).map(g => (String(g.id) === String(gid) ? { ...g, tabs: [] } : g))
          : deleteGroupById(allGroups, gid);
        if (next) await save(next);
      }
      toast(`已恢复 ${urls.length} 个标签页`);
    } else if (act === "rename") {
      const name = await openNameDialog({
        title: "命名分组",
        initialValue: group.title || "",
        placeholder: "输入分组名称（留空则清除名称）"
      });
      if (name === null) return;
      const next = cloneGroups(allGroups);
      next[gIdx].title = name.trim();
      await save(next);
    } else if (act === "lock") {
      const next = cloneGroups(allGroups);
      next[gIdx].locked = !next[gIdx].locked;
      await save(next);
    } else if (act === "del-group") {
      e.preventDefault();
      e.stopPropagation();
      if (group.locked) {
        toast("该分组已锁定，请先点击「解锁」后再删除");
        return;
      }
      const prev = cloneGroups(allGroups);
      const tabCount = group.tabs.length;
      const next = deleteGroupById(allGroups, gid);
      if (next && await save(next)) {
        toast(tabCount > 0 ? `已删除分组（${tabCount} 个标签页）` : "已删除空分组", { undoGroups: prev });
      }
    }
  } catch (err) {
    console.error("[OneTab Local] action failed:", err);
    toast("操作失败：" + err.message);
  }
});

document.getElementById("btnNewGroup").addEventListener("click", async () => {
  const name = await openNameDialog({
    title: "新建分组",
    initialValue: "",
    placeholder: "输入分组名称（例如：工作、待读资料）"
  });
  if (name === null) return;
  const { groups, group } = createGroup(allGroups, name);
  if (await save(groups)) {
    toast(`已新建分组「${group.title}」`);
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

function prepareImportedGroups(imported, existing) {
  const usedIds = new Set(existing.map(g => String(g.id)));
  return normalizeGroups(imported).map(g => {
    let id = g.id;
    while (!id || usedIds.has(id)) {
      id = makeId();
    }
    usedIds.add(id);
    return { ...g, id };
  });
}

const dlg = document.getElementById("importDlg");
const importTextEl = document.getElementById("importText");
const importFileInput = document.getElementById("importFileInput");
const importFileNameEl = document.getElementById("importFileName");

document.getElementById("btnImport").onclick = () => {
  importTextEl.value = "";
  importFileNameEl.textContent = "";
  importFileInput.value = "";
  dlg.showModal();
};
document.getElementById("importPickFile").onclick = () => importFileInput.click();
importFileInput.addEventListener("change", async () => {
  const file = importFileInput.files && importFileInput.files[0];
  if (!file) return;
  try {
    importTextEl.value = await file.text();
    importFileNameEl.textContent = `已读取：${file.name}`;
  } catch (err) {
    toast("读取文件失败：" + (err?.message || "请重试"));
  } finally {
    importFileInput.value = "";
  }
});
document.getElementById("importCancel").onclick = () => dlg.close();
document.getElementById("importSubmit").onclick = async () => {
  const parsed = parseImportText(importTextEl.value);
  if (parsed.mode === "groups") {
    const prepared = prepareImportedGroups(parsed.groups, allGroups);
    if (!prepared.length) { toast("备份文件中没有可导入的分组"); return; }
    if (await save([...prepared, ...allGroups])) {
      dlg.close();
      toast(`已导入 ${prepared.length} 个分组`);
    }
    return;
  }
  if (!parsed.tabs.length) { toast("未识别到有效链接"); return; }
  const group = {
    id: makeId(),
    title: "导入的链接",
    createdAt: Date.now(),
    locked: false,
    tabs: parsed.tabs
  };
  if (await save([group, ...allGroups])) {
    dlg.close();
    toast(`已导入 ${parsed.tabs.length} 个链接`);
  }
};

api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[STORAGE_KEY] && Array.isArray(changes[STORAGE_KEY].newValue)) {
    allGroups = normalizeGroups(changes[STORAGE_KEY].newValue);
    render();
  }
  if (changes[SETTINGS_KEY] && changes[SETTINGS_KEY].newValue && typeof changes[SETTINGS_KEY].newValue === "object") {
    settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    syncSettingsUI();
  }
});

load();
