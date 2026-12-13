function summarize(results) {
  const counts = { success: 0, already: 0, unavailable: 0, failed: 0, attention: 0 };
  for (const item of results) counts[item.result] += 1;
  return `共 ${results.length} 个账号：成功 ${counts.success}，已签到 ${counts.already}，不可签到 ${counts.unavailable}，失败 ${counts.failed}，需人工验证 ${counts.attention}`;
}

/** Each batch visits an account once. The activity is recorded before its result is saved. */
export function activityItems({ accounts = [], sites = [], activity = [], batch }) {
  const owners = new Map(accounts.map((account) => [account.id, account]));
  const names = new Map(sites.map((site) => [site.id, site.name]));
  const items = activity.map((event) => {
    const owner = owners.get(event.accountId);
    const name = owner
      ? owner.label || owner.identity?.email || owner.identity?.username || owner.username || "账号"
      : "已删除账号";
    return { ...event, name, siteName: names.get(event.siteId) || "" };
  });
  const results = (batch?.results || []).filter(Boolean);
  if (!results.length) return items;

  const batchSummary = summarize(results);
  const byAccount = new Map();
  // ISO timestamps are server-generated UTC strings. Keep manual, scheduled and previous runs separate.
  for (const event of items) {
    if (event.kind !== "checkin" || !event.message?.startsWith("批量：")) continue;
    if (event.at < batch.startedAt || (batch.finishedAt && event.at > batch.finishedAt)) continue;
    if (!byAccount.has(event.accountId)) byAccount.set(event.accountId, event);
  }
  for (const result of results) {
    const { accountId, siteId, at } = result;
    const ok = result.result === "success" || result.result === "already";
    let item = byAccount.get(accountId);
    if (!item || item.siteId !== siteId || item.at > at) {
      // The state endpoint returns only the latest 60 events, even for larger batches.
      item = { id: `batch:${batch.startedAt}:${accountId}`, kind: "checkin", at, accountId, siteId,
        message: `批量：${result.message}`, ok };
      items.push(item);
    } else if (item.ok !== ok) {
      // A save can fail after the activity has already recorded success.
      item.message = `批量：${result.message}`;
      item.ok = ok;
    }
    Object.assign(item, {
      name: result.label || result.currentLabel || item.name || "账号",
      siteName: result.siteName || names.get(siteId) || "",
      result: result.result, rewardText: result.rewardText, batchSummary, batchFinishedAt: batch.finishedAt,
    });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at));
}
