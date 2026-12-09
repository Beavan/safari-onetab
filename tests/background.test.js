"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const plain = v => JSON.parse(JSON.stringify(v));

function createBackgroundHarness(root, {
  initialTabs = [],
  initialGroups = [],
  failActionContext = false,
  simulateSafariShrinkQuotaBug = false,
  rejectPinnedInCreate = false
} = {}) {
  const bgCode = fs.readFileSync(path.join(root, "web/background.js"), "utf8");
  let tabs = initialTabs.map(t => ({ ...t }));
  let nextTabId = 1000;
  const storage = { onetab_groups_v1: plain(initialGroups) };
  let menus = [];
  const events = [];
  const listeners = {
    onInstalled: [],
    onStartup: [],
    onMenuClicked: [],
    onCommand: [],
    onMessage: []
  };

  const api = {
    runtime: {
      lastError: null,
      getURL: p => `safari-web-extension://TEST-ID/${p}`,
      onInstalled: { addListener: fn => listeners.onInstalled.push(fn) },
      onStartup: { addListener: fn => listeners.onStartup.push(fn) },
      onMessage: { addListener: fn => listeners.onMessage.push(fn) }
    },
    storage: {
      local: {
        get: async key => {
          if (Array.isArray(key)) {
            const res = {};
            for (const k of key) res[k] = storage[k];
            return res;
          }
          return { [key]: storage[key] };
        },
        set: async obj => {
          for (const [k, v] of Object.entries(obj)) {
            if (simulateSafariShrinkQuotaBug && Object.prototype.hasOwnProperty.call(storage, k)) {
              const oldSize = JSON.stringify(storage[k]).length;
              const newSize = JSON.stringify(v).length;
              if (newSize < oldSize) {
                throw new Error("Invalid call to browser.storage.local.set(). Exceeded storage quota.");
              }
            }
          }
          Object.assign(storage, plain(obj));
        },
        remove: async key => {
          const keys = Array.isArray(key) ? key : [key];
          for (const k of keys) delete storage[k];
        }
      }
    },
    windows: {
      update: async (id, opts) => { events.push({ op: "win.update", id, opts }); }
    },
    tabs: {
      query: async (q = {}) => tabs.filter(t => {
        if (q.windowId != null && t.windowId !== q.windowId) return false;
        if (q.currentWindow && t.windowId !== 1) return false;
        if (q.active && !t.active) return false;
        return true;
      }),
      create: async opts => {
        if (rejectPinnedInCreate && opts.pinned) {
          throw new Error("pinned unsupported in tabs.create");
        }
        const winId = opts.windowId ?? 1;
        const winTabs = tabs.filter(t => t.windowId === winId);
        const nt = {
          id: nextTabId++,
          windowId: winId,
          index: winTabs.length,
          active: Boolean(opts.active),
          pinned: Boolean(opts.pinned),
          url: opts.url,
          title: "OneTab Local"
        };
        if (nt.active) tabs.forEach(t => { if (t.windowId === winId) t.active = false; });
        tabs.push(nt);
        events.push({ op: "tabs.create", url: opts.url, windowId: winId, pinned: nt.pinned });
        return nt;
      },
      update: async (id, opts) => {
        const t = tabs.find(x => x.id === id);
        if (t && opts.active) {
          tabs.forEach(x => { if (x.windowId === t.windowId) x.active = false; });
          t.active = true;
        }
        if (t && typeof opts.pinned === "boolean") {
          t.pinned = opts.pinned;
        }
        events.push({ op: "tabs.update", id, opts });
        return t;
      },
      remove: async ids => {
        const arr = Array.isArray(ids) ? ids : [ids];
        events.push({ op: "tabs.remove", ids: arr });
        tabs = tabs.filter(t => !arr.includes(t.id));
      }
    },
    contextMenus: {
      removeAll: cb => { menus = []; if (cb) cb(); return Promise.resolve(); },
      create: (props, cb) => {
        if (failActionContext && props.contexts && props.contexts.includes("action")) {
          api.runtime.lastError = { message: "action context unsupported" };
          if (cb) cb();
          api.runtime.lastError = null;
          return props.id;
        }
        menus.push(props);
        if (cb) cb();
        return props.id;
      },
      onClicked: { addListener: fn => listeners.onMenuClicked.push(fn) }
    },
    commands: {
      onCommand: { addListener: fn => listeners.onCommand.push(fn) }
    }
  };

  const sandbox = { browser: api, console, Date, Math, Set, Promise, Array, Object, Boolean, String };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bgCode, sandbox);

  return {
    listeners,
    events,
    getTabs: () => tabs,
    getGroups: () => storage.onetab_groups_v1,
    getSettings: () => storage.onetab_settings_v1,
    getMenus: () => menus,
    sendMessage: (msg, sender = {}) => listeners.onMessage[0](msg, sender)
  };
}

module.exports = async function runBackgroundTests(test, root) {
  console.log("\n[2/3] background.js (Collect, Context Menus, Shortcuts, Storage)");

  await test("registers 8 context menus and falls back when 'action' context fails", async () => {
    const h = createBackgroundHarness(root, { failActionContext: true });
    h.listeners.onInstalled[0]();
    await new Promise(r => setTimeout(r, 20));
    const menus = h.getMenus();
    assert.strictEqual(menus.length, 8);
    assert.ok(menus.every(m => !m.contexts.includes("action")));
  });

  await test("open-onetab opens pinned OneTab tab without closing tabs and reuses existing tab", async () => {
    const h = createBackgroundHarness(root, {
      initialTabs: [{ id: 1, windowId: 1, index: 0, active: true, pinned: false, url: "https://a.com", title: "A" }]
    });
    await h.sendMessage({ type: "open-onetab", windowId: 1 });
    assert.strictEqual(h.getTabs().length, 2);
    assert.strictEqual(h.getGroups().length, 0);
    const oneTab = h.getTabs().find(t => t.url.includes("onetab.html"));
    assert.strictEqual(oneTab.pinned, true, "OneTab tab should be pinned automatically");
    await h.sendMessage({ type: "open-onetab", windowId: 1 });
    assert.strictEqual(h.getTabs().length, 2);
  });

  await test("open-onetab pins tab via tabs.update fallback if tabs.create rejects pinned, and pins unpinned existing tab", async () => {
    const h1 = createBackgroundHarness(root, {
      initialTabs: [{ id: 1, windowId: 1, index: 0, active: true, pinned: false, url: "https://a.com", title: "A" }],
      rejectPinnedInCreate: true
    });
    await h1.sendMessage({ type: "open-onetab", windowId: 1 });
    const created = h1.getTabs().find(t => t.url.includes("onetab.html"));
    assert.strictEqual(created.pinned, true);

    const h2 = createBackgroundHarness(root, {
      initialTabs: [
        { id: 1, windowId: 1, index: 0, active: true, pinned: false, url: "https://a.com", title: "A" },
        { id: 2, windowId: 1, index: 1, active: false, pinned: false, url: "safari-web-extension://TEST-ID/onetab.html", title: "OneTab Local" }
      ]
    });
    await h2.sendMessage({ type: "open-onetab", windowId: 1 });
    const existing = h2.getTabs().find(t => t.id === 2);
    assert.strictEqual(existing.pinned, true);
    assert.strictEqual(existing.active, true);
  });

  await test("collect current silently closes active tab when other tabs remain", async () => {
    const h = createBackgroundHarness(root, {
      initialTabs: [
        { id: 1, windowId: 1, index: 0, active: false, pinned: false, url: "https://a.com", title: "A" },
        { id: 2, windowId: 1, index: 1, active: true, pinned: false, url: "https://b.com", title: "B" }
      ]
    });
    const res = await h.sendMessage({ type: "collect", mode: "current", windowId: 1 });
    assert.strictEqual(res.collected, 1);
    assert.deepStrictEqual(h.getTabs().map(t => t.id), [1]);
    assert.strictEqual(h.events.some(e => e.op === "tabs.create"), false);
  });

  await test("collect current opens OneTab BEFORE closing the last tab in window", async () => {
    const h = createBackgroundHarness(root, {
      initialTabs: [{ id: 1, windowId: 1, index: 0, active: true, pinned: false, url: "https://only.com", title: "Only" }]
    });
    const res = await h.sendMessage({ type: "collect", mode: "current", windowId: 1 });
    assert.strictEqual(res.collected, 1);
    assert.strictEqual(h.getTabs().length, 1);
    assert.ok(h.getTabs()[0].url.includes("onetab.html"));
    const createIdx = h.events.findIndex(e => e.op === "tabs.create");
    const removeIdx = h.events.findIndex(e => e.op === "tabs.remove");
    assert.ok(createIdx !== -1 && createIdx < removeIdx);
  });

  await test("popup counts, right-tabs, others-tabs, and pinned-tab skipping work accurately", async () => {
    const h = createBackgroundHarness(root, {
      initialTabs: [
        { id: 1, windowId: 1, index: 0, active: false, pinned: true, url: "https://pin.com", title: "Pin" },
        { id: 2, windowId: 1, index: 1, active: false, pinned: false, url: "https://left.com", title: "Left" },
        { id: 3, windowId: 1, index: 2, active: true, pinned: false, url: "https://mid.com", title: "Mid" },
        { id: 4, windowId: 1, index: 3, active: false, pinned: false, url: "https://r1.com", title: "R1" },
        { id: 5, windowId: 1, index: 4, active: false, pinned: false, url: "https://r2.com", title: "R2" },
        { id: 6, windowId: 2, index: 0, active: true, pinned: false, url: "https://win2.com", title: "Win2" }
      ]
    });
    const st = await h.sendMessage({ type: "get-popup-state" });
    assert.deepStrictEqual(plain(st.counts), { window: 4, current: 1, others: 3, right: 2, all: 5 });

    const rRight = await h.sendMessage({ type: "collect", mode: "right", windowId: 1 });
    assert.strictEqual(rRight.collected, 2);
    assert.deepStrictEqual(h.getTabs().filter(t => t.windowId === 1).map(t => t.id), [1, 2, 3]);

    const rOthers = await h.sendMessage({ type: "collect", mode: "others", windowId: 1 });
    assert.strictEqual(rOthers.collected, 1);
    assert.deepStrictEqual(h.getTabs().filter(t => t.windowId === 1).map(t => t.id), [1, 3]);
  });

  await test("context menu works with undefined tab (Safari action) and blocks javascript: links", async () => {
    const h = createBackgroundHarness(root, {
      initialTabs: [
        { id: 1, windowId: 1, index: 0, active: true, pinned: false, url: "https://curr.com", title: "Curr" },
        { id: 2, windowId: 1, index: 1, active: false, pinned: false, url: "https://other.com", title: "Other" }
      ]
    });
    await h.listeners.onMenuClicked[0]({ menuItemId: "onetab-collect-current" }, undefined);
    assert.deepStrictEqual(h.getTabs().map(t => t.id), [2]);

    await h.listeners.onMenuClicked[0]({ menuItemId: "onetab-collect-link", linkUrl: "https://example.org", linkText: "Ex" }, undefined);
    assert.strictEqual(h.getGroups()[0].tabs[0].url, "https://example.org");

    const before = h.getGroups().length;
    await h.listeners.onMenuClicked[0]({ menuItemId: "onetab-collect-link", linkUrl: "javascript:alert(1)" }, undefined);
    assert.strictEqual(h.getGroups().length, before);
  });

  await test("keyboard commands trigger open-onetab and collect-current (skipping pinned)", async () => {
    const h = createBackgroundHarness(root, {
      initialTabs: [
        { id: 1, windowId: 1, index: 0, active: true, pinned: true, url: "https://pin.com", title: "Pin" },
        { id: 2, windowId: 1, index: 1, active: false, pinned: false, url: "https://keep.com", title: "Keep" }
      ]
    });
    await h.listeners.onCommand[0]("collect-current");
    assert.strictEqual(h.getTabs().length, 2);
    await h.listeners.onCommand[0]("open-onetab");
    assert.strictEqual(h.getTabs().length, 3);
  });

  await test("REGRESSION: save-groups & save-settings survive Safari WebKit shrink quota bug", async () => {
    const h = createBackgroundHarness(root, {
      initialGroups: [
        { id: "g1", title: "Group 1", locked: false, tabs: [{ title: "A", url: "https://a.com" }, { title: "B", url: "https://b.com" }] },
        { id: "g2", title: "Group 2", locked: false, tabs: [{ title: "C", url: "https://c.com" }] }
      ],
      simulateSafariShrinkQuotaBug: true
    });
    const res1 = await h.sendMessage({ type: "save-groups", groups: [h.getGroups()[1]] });
    assert.strictEqual(res1.ok, true);
    assert.strictEqual(h.getGroups().length, 1);

    const res2 = await h.sendMessage({ type: "save-groups", groups: [] });
    assert.strictEqual(res2.ok, true);
    assert.deepStrictEqual(plain(h.getGroups()), []);

    const res3 = await h.sendMessage({ type: "save-settings", settings: { keepOnOpen: true } });
    assert.strictEqual(res3.ok, true);
    assert.strictEqual(h.getSettings().keepOnOpen, true);
  });
};
