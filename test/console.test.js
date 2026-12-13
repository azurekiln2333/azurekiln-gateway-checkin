import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { activityItems } from "../web/src/activity.js";

const moment = (second) => `2026-12-12T11:00:${String(second).padStart(2, "0")}.000Z`;
const checkin = (id, second, source = "批量") => ({ id, accountId: "a", siteId: "s", kind: "checkin",
  at: moment(second), ok: true, message: `${source}：今天已签到` });

test("only the current batch check-in belongs to the result, preserving other actions and past runs", () => {
  const data = { sites: [{ id: "s", name: "改名后" }], accounts: [{ id: "a", label: "新备注" }],
    activity: [checkin("auto", 13, "定时"), checkin("now", 12), checkin("manual", 11, "手动"), checkin("old", 9)],
    batch: { startedAt: moment(10), finishedAt: moment(15), results: [
      { accountId: "a", siteId: "s", at: moment(14), label: "原备注", siteName: "原站点", result: "already",
        message: "今天已签到", rewardText: "10" },
      { accountId: "deleted", siteId: "s", at: moment(15), label: "旧备注", result: "failed", message: "签到失败" },
    ] } };
  const before = structuredClone(data);
  const entries = activityItems(data);
  assert.deepEqual(data, before);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].name, "旧备注");
  assert.equal(entries[0].result, "failed");
  assert.deepEqual(entries.slice(1).map((entry) => entry.id), ["auto", "now", "manual", "old"]);
  const current = entries[2];
  assert.equal(current.name, "原备注");
  assert.equal(current.siteName, "原站点");
  assert.equal(current.rewardText, "10");
  assert.equal(current.result, "already");
  assert.match(current.batchSummary, /已签到 1.*失败 1/);
  assert.equal(current.batchFinishedAt, moment(15));
  assert.equal(entries[3].name, "新备注");
  assert.equal(entries[4].batchSummary, undefined);
  assert.equal(activityItems({ ...data, batch: null }).length, 4);
});

test("a final batch failure corrects a premature success but keeps matching failure details", () => {
  const activity = [
    { ...checkin("second", 14), accountId: "b", ok: false, message: "批量：站点维护中" },
    { ...checkin("first", 11), message: "批量：签到成功 +10" },
  ];
  const before = structuredClone(activity);
  const entries = activityItems({ activity, batch: { startedAt: moment(10), finishedAt: moment(16), results: [
    { accountId: "a", siteId: "s", at: moment(12), result: "failed", message: "签到失败" },
    { accountId: "b", siteId: "s", at: moment(15), result: "failed", message: "签到失败" },
  ] } });
  assert.deepEqual(entries.map((entry) => entry.id), ["second", "first"]);
  assert.equal(entries[0].message, "批量：站点维护中");
  assert.equal(entries[1].at, moment(11));
  assert.equal(entries[1].result, "failed");
  assert.equal(entries[1].message, "批量：签到失败");
  assert.equal(entries[1].ok, false);
  assert.deepEqual(activity, before);
});

test("the rolling activity window never truncates unmatched accounts in a running batch", () => {
  const results = Array.from({ length: 73 }, (_, i) => ({ accountId: `a${i}`, siteId: "site", label: `账号 ${i}`,
    result: "success", at: moment(15), message: "签到成功" }));
  const activity = results.slice(-60).map((item) => ({ ...item, id: item.accountId, kind: "checkin", message: "批量：签到成功", ok: true }));
  const entries = activityItems({ activity, accounts: [], sites: [], batch: { running: true, startedAt: moment(10), results } });
  assert.equal(entries.length, 73);
  assert.equal(new Set(entries.map((entry) => entry.name)).size, 73);
  assert.equal(new Set(entries.map((entry) => entry.id)).size, 73);
  assert.ok(entries.every((entry) => entry.ok && entry.result === "success"));
});

test("the browser icon and all console surfaces use flat fills without shadows", () => {
  const web = new URL("../web/", import.meta.url);
  const favicon = fs.readFileSync(new URL("public/favicon.svg", web), "utf8");
  assert.doesNotMatch(favicon, /gradient|filter|url\(/i);
  assert.match(favicon, /#0052cc/i);
  const source = new URL("src/", web);
  for (const file of fs.readdirSync(source, { recursive: true })) {
    if (![".vue", ".css", ".svg"].includes(path.extname(file))) continue;
    const content = fs.readFileSync(path.join(import.meta.dirname, "../web/src", file), "utf8");
    assert.doesNotMatch(content, /gradient\s*\(|<\w*gradient|drop-shadow\s*\(|(?:box|text)-shadow:(?!\s*none\b)/i, file);
  }
});
