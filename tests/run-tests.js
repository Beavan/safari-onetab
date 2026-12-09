#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "web");
const PBXPROJ = path.join(ROOT, "xcode-proj/OneTab Local/OneTab Local.xcodeproj/project.pbxproj");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err && err.stack ? err.stack : err}`);
  }
}

async function runProjectChecks() {
  console.log("\n[1/3] Project & Manifest Integrity");

  await test("manifest.json declares MV3, required permissions, popup, and commands", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(WEB_DIR, "manifest.json"), "utf8"));
    assert.strictEqual(manifest.manifest_version, 3);
    for (const perm of ["tabs", "storage", "unlimitedStorage", "contextMenus"]) {
      assert.ok(manifest.permissions.includes(perm), `Missing permission: ${perm}`);
    }
    assert.strictEqual(manifest.action.default_popup, "popup.html");
    assert.ok(manifest.commands["open-onetab"], "Missing open-onetab command");
    assert.ok(manifest.commands["collect-current"], "Missing collect-current command");
  });

  await test("every web/ top-level asset is registered in Xcode project.pbxproj", () => {
    const pbx = fs.readFileSync(PBXPROJ, "utf8");
    const webEntries = fs.readdirSync(WEB_DIR).filter(f => !f.startsWith("."));
    for (const entry of webEntries) {
      assert.ok(pbx.includes(`/* ${entry} in Resources */`), `${entry} missing in PBXResourcesBuildPhase`);
      assert.ok(pbx.includes(`path = ../../../web/${entry};`), `${entry} missing in PBXFileReference`);
    }
  });

  await test("onetab.html declares favicon icon links that exist under web/", () => {
    const html = fs.readFileSync(path.join(WEB_DIR, "onetab.html"), "utf8");
    const matches = [...html.matchAll(/<link[^>]+rel="icon"[^>]+href="([^"]+)"/g)];
    assert.ok(matches.length > 0, "onetab.html must declare a favicon link for pinned tab display");
    for (const m of matches) {
      assert.ok(fs.existsSync(path.join(WEB_DIR, m[1])), `Favicon asset missing: ${m[1]}`);
    }
  });

  await test("repository contains no hardcoded Team ID or personal path in project.pbxproj", () => {
    const pbx = fs.readFileSync(PBXPROJ, "utf8");
    const teamMatches = pbx.match(/DEVELOPMENT_TEAM\s*=\s*[^;]+;/g) || [];
    for (const line of teamMatches) {
      assert.strictEqual(line.trim(), 'DEVELOPMENT_TEAM = "";', `Hardcoded Team ID found: ${line}`);
    }
    assert.ok(!/\/Users\//.test(pbx), "Hardcoded /Users/ path found in project.pbxproj");
  });
}

(async () => {
  await runProjectChecks();
  await require("./background.test.js")(test, ROOT);
  await require("./onetab.test.js")(test, ROOT);

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
