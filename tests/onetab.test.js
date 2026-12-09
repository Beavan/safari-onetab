"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const plain = v => JSON.parse(JSON.stringify(v));

function loadOneTabLogic(root, { simulateSafariShrinkQuotaBug = false } = {}) {
  const src = fs.readFileSync(path.join(root, "web/onetab.js"), "utf8");
  const fnNames = [
    "makeId",
    "cloneGroups",
    "shouldKeepEmptyGroup",
    "normalizeGroups",
    "normalizeSettings",
    "safeLocalSet",
    "parseImportText",
    "prepareImportedGroups",
    "createGroup",
    "deleteTabAt",
    "deleteGroupById",
    "renameTabAt",
    "moveTab"
  ];
  const extracted = fnNames.map(name => {
    const m = src.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}|async function ${name}\\([\\s\\S]*?\\n\\}`));
    assert.ok(m, `Expected function ${name} in web/onetab.js`);
    return m[0];
  }).join("\n\n");

  const storage = {};
  const api = {
    storage: {
      local: {
        set: async obj => {
          for (const [k, v] of Object.entries(obj)) {
            if (simulateSafariShrinkQuotaBug && Object.prototype.hasOwnProperty.call(storage, k)) {
              if (JSON.stringify(v).length < JSON.stringify(storage[k]).length) {
                throw new Error("Invalid call to browser.storage.local.set(). Exceeded storage quota.");
              }
            }
          }
          Object.assign(storage, plain(obj));
        },
        remove: async key => { delete storage[key]; }
      }
    }
  };

  const sb = { api, Date, Math, JSON, String, Number, Boolean, Array, Set, Object };
  vm.runInNewContext(extracted, sb);
  return { ...sb, storage };
}

module.exports = async function runOneTabTests(test, root) {
  console.log("\n[3/3] onetab.js (Groups, Delete, Lock, Drag-and-Drop, Rename, Import, Storage)");

  await test("normalizeGroups fills missing IDs and invalid tabs arrays", () => {
    const ot = loadOneTabLogic(root);
    const norm = ot.normalizeGroups([{ title: "legacy", tabs: [{ url: "https://a.com" }] }, {}]);
    assert.strictEqual(norm.length, 2);
    assert.ok(typeof norm[0].id === "string" && norm[0].id.length > 0);
    assert.deepStrictEqual(plain(norm[1].tabs), []);
  });

  await test("createGroup creates empty group with custom or default title", () => {
    const ot = loadOneTabLogic(root);
    const r1 = ot.createGroup([], "工作资料");
    assert.strictEqual(r1.group.title, "工作资料");
    assert.deepStrictEqual(plain(r1.group.tabs), []);

    const r2 = ot.createGroup(r1.groups, "   ");
    assert.strictEqual(r2.group.title, "新建分组");
    assert.strictEqual(r2.groups.length, 2);
  });

  await test("deleteTabAt removes tab, removes empty unnamed group, keeps empty named group", () => {
    const ot = loadOneTabLogic(root);
    const groups = [
      { id: "g-unnamed", title: "", locked: false, tabs: [{ url: "https://a.com" }] },
      { id: "g-named", title: "常用", locked: false, tabs: [{ url: "https://b.com" }] },
      { id: "g-multi", title: "", locked: false, tabs: [{ url: "https://c.com" }, { url: "https://d.com" }] }
    ];
    const a1 = ot.deleteTabAt(groups, "g-unnamed", 0);
    assert.strictEqual(a1.find(g => g.id === "g-unnamed"), undefined);

    const a2 = ot.deleteTabAt(a1, "g-named", 0);
    assert.strictEqual(a2.find(g => g.id === "g-named").tabs.length, 0);

    const a3 = ot.deleteTabAt(a2, "g-multi", 0);
    assert.deepStrictEqual(plain(a3.find(g => g.id === "g-multi").tabs.map(t => t.url)), ["https://d.com"]);
  });

  await test("REGRESSION: locked group blocks single-tab delete and cross-group drag-out", () => {
    const ot = loadOneTabLogic(root);
    const groups = [
      { id: "locked", title: "重要", locked: true, tabs: [{ url: "https://a.com" }, { url: "https://b.com" }] },
      { id: "open", title: "", locked: false, tabs: [{ url: "https://c.com" }] }
    ];
    assert.strictEqual(ot.deleteTabAt(groups, "locked", 0), null);

    const outRes = ot.moveTab(groups, { srcGid: "locked", srcIdx: 0, dstGid: "open", insertIdx: 0 });
    assert.strictEqual(outRes.blockedLocked, true);

    const reorder = ot.moveTab(groups, { srcGid: "locked", srcIdx: 0, dstGid: "locked", insertIdx: 2 });
    assert.deepStrictEqual(plain(reorder.groups[0].tabs.map(t => t.url)), ["https://b.com", "https://a.com"]);

    const dragIn = ot.moveTab(groups, { srcGid: "open", srcIdx: 0, dstGid: "locked", insertIdx: 0 });
    assert.strictEqual(dragIn.movedCrossGroup, true);
    assert.strictEqual(dragIn.groups.length, 1);
    assert.strictEqual(dragIn.groups[0].tabs.length, 3);
  });

  await test("deleteGroupById deletes group cleanly down to empty list", () => {
    const ot = loadOneTabLogic(root);
    const groups = [
      { id: "g1", title: "", locked: false, tabs: [{ url: "https://a.com" }, { url: "https://b.com" }] },
      { id: "g2", title: "空组", locked: false, tabs: [] }
    ];
    const a1 = ot.deleteGroupById(groups, "g1");
    assert.deepStrictEqual(plain(a1.map(g => g.id)), ["g2"]);
    const a2 = ot.deleteGroupById(a1, "g2");
    assert.deepStrictEqual(plain(a2), []);
  });

  await test("moveTab supports same-group reorder, no-op check, and cross-group drag", () => {
    const ot = loadOneTabLogic(root);
    const groups = [
      { id: "g1", title: "", locked: false, tabs: [{ url: "https://a.com" }] },
      { id: "g2", title: "", locked: false, tabs: [{ url: "https://b.com" }, { url: "https://c.com" }, { url: "https://d.com" }] }
    ];
    assert.strictEqual(ot.moveTab(groups, { srcGid: "g2", srcIdx: 1, dstGid: "g2", insertIdx: 1 }), null);
    assert.strictEqual(ot.moveTab(groups, { srcGid: "g2", srcIdx: 1, dstGid: "g2", insertIdx: 2 }), null);

    const down = ot.moveTab(groups, { srcGid: "g2", srcIdx: 0, dstGid: "g2", insertIdx: 3 });
    assert.deepStrictEqual(plain(down.groups[1].tabs.map(t => t.url)), ["https://c.com", "https://d.com", "https://b.com"]);

    const cross = ot.moveTab(groups, { srcGid: "g1", srcIdx: 0, dstGid: "g2", insertIdx: 1 });
    assert.strictEqual(cross.groups.length, 1);
    assert.deepStrictEqual(plain(cross.groups[0].tabs.map(t => t.url)), ["https://b.com", "https://a.com", "https://c.com", "https://d.com"]);
  });

  await test("renameTabAt renames tab and falls back to URL when cleared", () => {
    const ot = loadOneTabLogic(root);
    const groups = [{ id: "g1", title: "", locked: false, tabs: [{ title: "Old", url: "https://ex.com" }] }];
    const r1 = ot.renameTabAt(groups, "g1", 0, "  新标题  ");
    assert.strictEqual(r1[0].tabs[0].title, "新标题");
    const r2 = ot.renameTabAt(r1, "g1", 0, "   ");
    assert.strictEqual(r2[0].tabs[0].title, "https://ex.com");
  });

  await test("parseImportText & prepareImportedGroups parse all 4 formats and dedup colliding IDs", () => {
    const ot = loadOneTabLogic(root);
    const jsonParsed = ot.parseImportText(JSON.stringify([{ id: "g1", title: "Backup", tabs: [{ url: "https://a.com" }] }]));
    assert.strictEqual(jsonParsed.mode, "groups");
    const prep = ot.prepareImportedGroups(jsonParsed.groups, [{ id: "g1", title: "Existing", tabs: [] }]);
    assert.notStrictEqual(prep[0].id, "g1");

    const mixed = ot.parseImportText([
      "- [MD Link](https://md.example.com)",
      "https://pipe.example.com | Pipe Title",
      "https://plain.example.com",
      "https://plain.example.com"
    ].join("\n"));
    assert.strictEqual(mixed.mode, "tabs");
    assert.strictEqual(mixed.tabs.length, 3);
    assert.strictEqual(mixed.tabs[0].title, "MD Link");
    assert.strictEqual(mixed.tabs[1].title, "Pipe Title");
  });

  await test("REGRESSION: safeLocalSet recovers from Safari shrink quota error via remove+set", async () => {
    const ot = loadOneTabLogic(root, { simulateSafariShrinkQuotaBug: true });
    await ot.safeLocalSet("onetab_groups_v1", [{ id: "g1", tabs: [{ url: "https://a.com" }, { url: "https://b.com" }] }]);
    await ot.safeLocalSet("onetab_groups_v1", []);
    assert.deepStrictEqual(plain(ot.storage.onetab_groups_v1), []);
  });
};
