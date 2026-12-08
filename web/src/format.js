const formatters = new Map();
const pad = (value) => String(value).padStart(2, "0");

function parts(ms, timeZone) {
  const key = timeZone || "";
  if (!formatters.has(key)) {
    formatters.set(key, new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || undefined, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }));
  }
  const out = {};
  for (const { type, value } of formatters.get(key).formatToParts(new Date(ms))) {
    if (type !== "literal") out[type] = Number(value);
  }
  return out;
}

export function dayKey(ms, timeZone) {
  const p = parts(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function clock(iso, timeZone) {
  if (!iso) return "—";
  const p = parts(Date.parse(iso), timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Full timestamp in the configured time zone: "2026-12-08 08:31". */
export function stamp(iso, timeZone) {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const p = parts(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Days in a month, addressed by a `YYYY-MM` key. */
export function daysInMonth(monthKey) {
  const [year, month] = String(monthKey).split("-").map(Number);
  if (!year || !month) return 0;
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Weekday index (0 = Monday) of the first day of a `YYYY-MM` month. */
export function firstWeekday(monthKey) {
  const [year, month] = String(monthKey).split("-").map(Number);
  if (!year || !month) return 0;
  return (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
}

/** "今天 08:31" / "明天 08:37" / "昨天 22:10" / "12-05 08:30" */
export function dayTime(iso, timeZone) {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const now = Date.now();
  const key = dayKey(ms, timeZone);
  const p = parts(ms, timeZone);
  let label = `${pad(p.month)}-${pad(p.day)}`;
  if (key === dayKey(now, timeZone)) label = "今天";
  else if (key === dayKey(now + 86400000, timeZone)) label = "明天";
  else if (key === dayKey(now - 86400000, timeZone)) label = "昨天";
  return `${label} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** "3 小时后" / "5 分钟前" / "刚刚" */
export function fromNow(iso) {
  if (!iso) return "";
  const diff = Date.parse(iso) - Date.now();
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? "后" : "前";
  if (abs < 60000) return diff >= 0 ? "1 分钟内" : "刚刚";
  if (abs < 3600000) return `${Math.round(abs / 60000)} 分钟${suffix}`;
  if (abs < 48 * 3600000) return `${Math.round(abs / 3600000)} 小时${suffix}`;
  return `${Math.round(abs / 86400000)} 天${suffix}`;
}

export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url || "";
  }
}

export function hueOf(text) {
  let hash = 0;
  for (const char of String(text)) hash = (hash * 31 + char.codePointAt(0)) % 360;
  return hash;
}

export const GATEWAY_LABEL = { sub2api: "Sub2API", newapi: "New API" };
