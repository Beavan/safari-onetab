const api = globalThis.browser || globalThis.chrome;
const STORAGE_KEY = "onetab_groups_v1";

const SKIP_PREFIXES = [
  "favorites://",
  "topsites://",
  "bookmarks://",
  "history://",
  "about:blank",
  "safari-extension://",
  "safari-web-extension://",
  "safari-resource://"
];

function getOneTabUrl() {
  return api.runtime.getURL("onetab.html");
}

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

async function loadGroups() {
  const data = await api.storage.local.get(STORAGE_KEY);
  return Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
}

async function saveGroups(groups) {
  await api.storage.local.set({ [STORAGE_KEY]: groups });
}

async function openOrFocusOneTab(windowId) {
  const onetabUrl = getOneTabUrl();
  const existing = await api.tabs.query(windowId != null ? { windowId } : { currentWindow: true });
  const found = existing.find(t => (t.url || "").startsWith(onetabUrl));
  if (found) {
    await api.tabs.update(found.id, { active: true });
    return found;
  }
  const createOpts = { url: onetabUrl, active: true };
  if (windowId != null) createOpts.windowId = windowId;
  return api.tabs.create(createOpts);
}

async function collectTabs({ allWindows = false, windowId = null, keepOpen = false } = {}) {
  const onetabUrl = getOneTabUrl();
  const query = allWindows ? {} : (windowId != null ? { windowId } : { currentWindow: true });
  const allTabs = await api.tabs.query(query);

  const seenUrls = new Set();
  const collected = [];
  const tabIdsToClose = [];

  for (const t of allTabs) {
    if (t.pinned) continue;
    const url = (t.url || "").trim();
    if (!url || url.startsWith(onetabUrl)) continue;
    if (SKIP_PREFIXES.some(p => url.startsWith(p))) continue;

    tabIdsToClose.push(t.id);
    if (!seenUrls.has(url)) {
      seenUrls.add(url);
      collected.push({
        title: (t.title || url).trim(),
        url
      });
    }
  }

  let group = null;
  if (collected.length > 0) {
    const groups = await loadGroups();
    group = {
      id: makeId(),
      title: "",
      createdAt: Date.now(),
      locked: false,
      tabs: collected
    };
    groups.unshift(group);
    await saveGroups(groups);
  }

  // Always ensure OneTab page is open BEFORE closing collected tabs so Safari keeps the window alive
  const targetWindowId = windowId ?? (allTabs[0] ? allTabs[0].windowId : null);
  const oneTab = await openOrFocusOneTab(targetWindowId);

  if (!keepOpen && tabIdsToClose.length > 0) {
    const safeIds = tabIdsToClose.filter(id => id !== oneTab.id);
    if (safeIds.length > 0) {
      await api.tabs.remove(safeIds);
    }
  }

  return { collected: collected.length, group };
}

api.action.onClicked.addListener(async tab => {
  try {
    await collectTabs({ allWindows: false, windowId: tab?.windowId ?? null, keepOpen: false });
  } catch (err) {
    console.error("[OneTab Local] collect failed:", err);
  }
});

api.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg !== "object") return undefined;
  if (msg.type === "collect") {
    return collectTabs({
      allWindows: Boolean(msg.allWindows),
      windowId: sender?.tab?.windowId ?? null,
      keepOpen: Boolean(msg.keepOpen)
    });
  }
  return undefined;
});
