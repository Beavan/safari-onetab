const api = globalThis.browser || globalThis.chrome;
const STORAGE_KEY = "onetab_groups_v1";
const SETTINGS_KEY = "onetab_settings_v1";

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

const MENU_IDS = {
  ROOT: "onetab-root",
  OPEN: "onetab-open",
  SEP_1: "onetab-sep-1",
  COLLECT_CURRENT: "onetab-collect-current",
  COLLECT_OTHERS: "onetab-collect-others",
  COLLECT_RIGHT: "onetab-collect-right",
  COLLECT_WINDOW: "onetab-collect-window",
  COLLECT_LINK: "onetab-collect-link"
};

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

async function safeStorageSet(key, value) {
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

async function saveGroups(groups) {
  await safeStorageSet(STORAGE_KEY, groups);
}

function isCollectableTab(tab, onetabUrl) {
  if (!tab || tab.pinned) return false;
  const url = (tab.url || "").trim();
  if (!url || url.startsWith(onetabUrl)) return false;
  if (SKIP_PREFIXES.some(p => url.startsWith(p))) return false;
  return true;
}

function selectCandidateTabs(tabs, { mode, activeTab, onetabUrl }) {
  if (mode === "current") {
    return activeTab && isCollectableTab(activeTab, onetabUrl) ? [activeTab] : [];
  }
  if (mode === "others") {
    if (!activeTab) return [];
    return tabs.filter(t => t.id !== activeTab.id && isCollectableTab(t, onetabUrl));
  }
  if (mode === "right") {
    if (!activeTab || typeof activeTab.index !== "number") return [];
    return tabs.filter(
      t => typeof t.index === "number" && t.index > activeTab.index && isCollectableTab(t, onetabUrl)
    );
  }
  return tabs.filter(t => isCollectableTab(t, onetabUrl));
}

async function resolveActiveContext(windowId = null, tab = null) {
  let activeTab = tab && tab.id != null ? tab : null;
  let targetWindowId = windowId ?? activeTab?.windowId ?? null;

  if (!activeTab) {
    const activeTabs = await api.tabs.query(
      targetWindowId != null ? { windowId: targetWindowId, active: true } : { currentWindow: true, active: true }
    );
    activeTab = activeTabs[0] || null;
    if (targetWindowId == null && activeTab) {
      targetWindowId = activeTab.windowId;
    }
  }

  return { activeTab, windowId: targetWindowId };
}

async function ensureTabPinned(tab) {
  if (!tab || tab.pinned || tab.id == null) return tab;
  try {
    return (await api.tabs.update(tab.id, { pinned: true })) || tab;
  } catch {
    return tab;
  }
}

async function openOrFocusOneTab(windowId = null) {
  const onetabUrl = getOneTabUrl();
  const query = windowId != null ? { windowId } : { currentWindow: true };
  const existing = await api.tabs.query(query);
  const found = existing.find(t => (t.url || "").startsWith(onetabUrl));
  if (found) {
    await api.tabs.update(found.id, { active: true });
    await ensureTabPinned(found);
    if (found.windowId != null && api.windows?.update) {
      try { await api.windows.update(found.windowId, { focused: true }); } catch {}
    }
    return found;
  }
  const baseOpts = { url: onetabUrl, active: true };
  if (windowId != null) baseOpts.windowId = windowId;
  let created;
  try {
    created = await api.tabs.create({ ...baseOpts, pinned: true });
  } catch {
    created = await api.tabs.create(baseOpts);
  }
  await ensureTabPinned(created);
  return created;
}

async function collectTabs({
  mode = null,
  allWindows = false,
  windowId = null,
  activeTab = null,
  keepOpen = false,
  focusOneTab = null
} = {}) {
  const resolvedMode = mode || (allWindows ? "all" : "window");
  const onetabUrl = getOneTabUrl();
  const ctx = await resolveActiveContext(windowId, activeTab);
  const targetWindowId = ctx.windowId;

  const query = resolvedMode === "all"
    ? {}
    : (targetWindowId != null ? { windowId: targetWindowId } : { currentWindow: true });
  const scopeTabs = await api.tabs.query(query);
  const resolvedActive = ctx.activeTab || scopeTabs.find(t => t.active) || null;
  const candidates = selectCandidateTabs(scopeTabs, {
    mode: resolvedMode,
    activeTab: resolvedActive,
    onetabUrl
  });

  const seenUrls = new Set();
  const collected = [];
  const tabIdsToClose = [];

  for (const t of candidates) {
    const url = (t.url || "").trim();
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

  const shouldFocusDefault = resolvedMode === "window" || resolvedMode === "all";
  let shouldOpenOneTab = focusOneTab !== null ? Boolean(focusOneTab) : (shouldFocusDefault && collected.length > 0);

  // Keep Safari window alive if closing tabs would leave the target window empty
  if (!keepOpen && tabIdsToClose.length > 0 && !shouldOpenOneTab) {
    const closeSet = new Set(tabIdsToClose);
    const windowTabs = resolvedMode === "all"
      ? scopeTabs.filter(t => t.windowId === (targetWindowId ?? scopeTabs[0]?.windowId))
      : scopeTabs;
    const remainingCount = windowTabs.filter(t => !closeSet.has(t.id)).length;
    if (remainingCount === 0) {
      shouldOpenOneTab = true;
    }
  }

  let oneTab = null;
  if (shouldOpenOneTab) {
    const openWinId = targetWindowId ?? (scopeTabs[0] ? scopeTabs[0].windowId : null);
    oneTab = await openOrFocusOneTab(openWinId);
  }

  if (!keepOpen && tabIdsToClose.length > 0) {
    const safeIds = oneTab ? tabIdsToClose.filter(id => id !== oneTab.id) : tabIdsToClose;
    if (safeIds.length > 0) {
      await api.tabs.remove(safeIds);
    }
  }

  return { collected: collected.length, closed: keepOpen ? 0 : tabIdsToClose.length, group };
}

async function collectLink({ url, title = "" } = {}) {
  const cleanUrl = (url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { collected: 0, group: null };
  }
  const groups = await loadGroups();
  const group = {
    id: makeId(),
    title: "",
    createdAt: Date.now(),
    locked: false,
    tabs: [{ title: (title || cleanUrl).trim(), url: cleanUrl }]
  };
  groups.unshift(group);
  await saveGroups(groups);
  return { collected: 1, group };
}

async function getPopupState() {
  const onetabUrl = getOneTabUrl();
  const [groups, currentWindowTabs, allWindowTabs] = await Promise.all([
    loadGroups(),
    api.tabs.query({ currentWindow: true }),
    api.tabs.query({})
  ]);

  const activeTab = currentWindowTabs.find(t => t.active) || null;
  const totalTabs = groups.reduce((acc, g) => acc + (g.tabs || []).length, 0);

  return {
    totalTabs,
    totalGroups: groups.length,
    windowId: activeTab?.windowId ?? currentWindowTabs[0]?.windowId ?? null,
    activeTabId: activeTab?.id ?? null,
    counts: {
      window: selectCandidateTabs(currentWindowTabs, { mode: "window", activeTab, onetabUrl }).length,
      current: selectCandidateTabs(currentWindowTabs, { mode: "current", activeTab, onetabUrl }).length,
      others: selectCandidateTabs(currentWindowTabs, { mode: "others", activeTab, onetabUrl }).length,
      right: selectCandidateTabs(currentWindowTabs, { mode: "right", activeTab, onetabUrl }).length,
      all: selectCandidateTabs(allWindowTabs, { mode: "all", activeTab, onetabUrl }).length
    }
  };
}

function removeAllContextMenus() {
  if (!api.contextMenus?.removeAll) return Promise.resolve();
  return new Promise(resolve => {
    try {
      const res = api.contextMenus.removeAll(() => resolve());
      if (res && typeof res.then === "function") {
        res.then(resolve, resolve);
      }
    } catch {
      resolve();
    }
  });
}

function createMenuSafe(props, fallbackContexts = null) {
  return new Promise(resolve => {
    const tryFallback = () => {
      if (!fallbackContexts) { resolve(); return; }
      try {
        api.contextMenus.create({ ...props, contexts: fallbackContexts }, () => {
          void api.runtime?.lastError;
          resolve();
        });
      } catch {
        resolve();
      }
    };

    try {
      api.contextMenus.create(props, () => {
        if (api.runtime?.lastError) {
          tryFallback();
        } else {
          resolve();
        }
      });
    } catch {
      tryFallback();
    }
  });
}

let menuSetupPromise = null;
function setupContextMenus() {
  if (!api.contextMenus?.create) return Promise.resolve();
  if (menuSetupPromise) return menuSetupPromise;

  menuSetupPromise = (async () => {
    await removeAllContextMenus();

    const mainContexts = ["page", "action"];
    const fallbackContexts = ["page"];

    await createMenuSafe({
      id: MENU_IDS.ROOT,
      title: "OneTab Local",
      contexts: mainContexts
    }, fallbackContexts);

    const children = [
      { id: MENU_IDS.OPEN, title: "打开 OneTab 页面" },
      { id: MENU_IDS.SEP_1, type: "separator" },
      { id: MENU_IDS.COLLECT_CURRENT, title: "仅收纳当前标签页" },
      { id: MENU_IDS.COLLECT_OTHERS, title: "收纳除当前外的其他标签页" },
      { id: MENU_IDS.COLLECT_RIGHT, title: "收纳右侧标签页" },
      { id: MENU_IDS.COLLECT_WINDOW, title: "收纳当前窗口全部标签页" }
    ];

    for (const item of children) {
      await createMenuSafe({
        ...item,
        parentId: MENU_IDS.ROOT,
        contexts: mainContexts
      }, fallbackContexts);
    }

    await createMenuSafe({
      id: MENU_IDS.COLLECT_LINK,
      title: "将此链接加入 OneTab",
      contexts: ["link"]
    });
  })().finally(() => {
    menuSetupPromise = null;
  });

  return menuSetupPromise;
}

if (api.runtime?.onInstalled) {
  api.runtime.onInstalled.addListener(() => {
    setupContextMenus().catch(err => console.error("[OneTab Local] menu setup failed:", err));
  });
}

if (api.runtime?.onStartup) {
  api.runtime.onStartup.addListener(() => {
    setupContextMenus().catch(err => console.error("[OneTab Local] menu setup failed:", err));
  });
}

if (api.contextMenus?.onClicked) {
  api.contextMenus.onClicked.addListener(async (info, tab) => {
    try {
      const windowId = tab?.windowId ?? null;
      switch (info.menuItemId) {
        case MENU_IDS.OPEN:
          await openOrFocusOneTab(windowId);
          break;
        case MENU_IDS.COLLECT_CURRENT:
          await collectTabs({ mode: "current", windowId, activeTab: tab || null });
          break;
        case MENU_IDS.COLLECT_OTHERS:
          await collectTabs({ mode: "others", windowId, activeTab: tab || null });
          break;
        case MENU_IDS.COLLECT_RIGHT:
          await collectTabs({ mode: "right", windowId, activeTab: tab || null });
          break;
        case MENU_IDS.COLLECT_WINDOW:
          await collectTabs({ mode: "window", windowId, activeTab: tab || null });
          break;
        case MENU_IDS.COLLECT_LINK:
          await collectLink({
            url: info.linkUrl,
            title: info.linkText || info.selectionText || info.linkUrl
          });
          break;
        default:
          break;
      }
    } catch (err) {
      console.error("[OneTab Local] context menu action failed:", err);
    }
  });
}

if (api.commands?.onCommand) {
  api.commands.onCommand.addListener(async command => {
    try {
      if (command === "open-onetab") {
        await openOrFocusOneTab(null);
      } else if (command === "collect-current") {
        await collectTabs({ mode: "current" });
      }
    } catch (err) {
      console.error("[OneTab Local] command failed:", err);
    }
  });
}

if (api.runtime?.onMessage) {
  api.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || typeof msg !== "object") return undefined;

    if (msg.type === "open-onetab") {
      return openOrFocusOneTab(msg.windowId ?? sender?.tab?.windowId ?? null).then(() => ({ ok: true }));
    }
    if (msg.type === "get-popup-state") {
      return getPopupState();
    }
    if (msg.type === "save-groups") {
      if (!Array.isArray(msg.groups)) {
        return Promise.resolve({ ok: false, error: "invalid groups" });
      }
      return saveGroups(msg.groups).then(() => ({ ok: true }));
    }
    if (msg.type === "save-settings") {
      if (!msg.settings || typeof msg.settings !== "object") {
        return Promise.resolve({ ok: false, error: "invalid settings" });
      }
      return safeStorageSet(SETTINGS_KEY, msg.settings).then(() => ({ ok: true }));
    }
    if (msg.type === "collect") {
      return collectTabs({
        mode: msg.mode || (msg.allWindows ? "all" : "window"),
        allWindows: Boolean(msg.allWindows),
        windowId: msg.windowId ?? sender?.tab?.windowId ?? null,
        keepOpen: Boolean(msg.keepOpen),
        focusOneTab: typeof msg.focusOneTab === "boolean" ? msg.focusOneTab : null
      });
    }
    return undefined;
  });
}
