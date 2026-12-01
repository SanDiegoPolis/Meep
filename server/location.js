import { lunarMonthStarts } from "./data/lunar-months.js";

const dayMs = 86_400_000;
const lunarFormatter = new Intl.DateTimeFormat("en-u-ca-chinese-nu-latn", {
  timeZone: "UTC", month: "numeric", day: "numeric",
});
let lastLunarDate;

export function calendar(timeZone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  return (timestamp) => formatter.format(timestamp);
}

export function isDay(value) {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isMonthDay(value) {
  return typeof value === "string" && isDay("2000-" + value);
}

export function isLunarMonthDay(value) {
  return typeof value === "string" && /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|30)$/.test(value);
}

function lunarDate(day) {
  if (lastLunarDate?.solar === day) return lastLunarDate;
  let low = 0;
  let high = lunarMonthStarts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (lunarMonthStarts[middle][0] <= day) low = middle + 1;
    else high = middle;
  }
  const time = Date.parse(day);
  if (low > 0 && low < lunarMonthStarts.length) {
    const [start, signedMonth] = lunarMonthStarts[low - 1];
    const next = lunarMonthStarts[low][0];
    return lastLunarDate = {
      solar: day, month: Math.abs(signedMonth), leap: signedMonth < 0,
      date: (time - Date.parse(start)) / dayMs + 1, length: (Date.parse(next) - Date.parse(start)) / dayMs,
    };
  }
  const parts = lunarFormatter.formatToParts(time);
  const month = parts.find((part) => part.type === "month").value;
  const date = Number(parts.find((part) => part.type === "day").value);
  const length = date === 29 && lunarFormatter.formatToParts(time + dayMs)
    .some((part) => part.type === "day" && part.value === "1") ? 29 : 30;
  return lastLunarDate = { solar: day, month: parseInt(month, 10), leap: !/^\d+$/.test(month), date, length };
}

function lunarBoundary(value, current) {
  const [month, date] = value.split("-").map(Number);
  const last = current.month === month && !current.leap ? current.length : 30;
  return month * 64 + Math.min(date, last);
}

function matches(rule, day) {
  if (!rule.annual) return rule.start <= day && day <= rule.end;
  if (rule.calendar === "lunar") {
    const current = lunarDate(day);
    const position = current.month * 64 + (current.leap ? 32 : 0) + current.date;
    const start = lunarBoundary(rule.start, current);
    const end = lunarBoundary(rule.end, current);
    return rule.start <= rule.end ? start <= position && position <= end : start <= position || position <= end;
  }
  const monthDay = day.slice(5);
  if (rule.start <= rule.end) return rule.start <= monthDay && monthDay <= rule.end;
  return rule.start <= monthDay || monthDay <= rule.end;
}

export function nextTripPeriod(rule, day) {
  if (!rule.annual) return rule.start >= day ? { start: rule.start, end: rule.end } : null;
  const firstYear = Number(day.slice(0, 4));
  const crossesYear = rule.start > rule.end;
  // A 29 February-only trip can be eight years apart around a century.
  for (let year = firstYear; year <= Math.min(firstYear + 8, 9999 - Number(crossesYear)); year++) {
    const endYear = year + Number(crossesYear);
    const startPrefix = String(year).padStart(4, "0") + "-";
    const endPrefix = String(endYear).padStart(4, "0") + "-";
    const start = isDay(startPrefix + rule.start) ? startPrefix + rule.start : startPrefix + "03-01";
    const end = isDay(endPrefix + rule.end) ? endPrefix + rule.end : endPrefix + "02-28";
    if (start >= day && start <= end) return { start, end };
  }
  return null;
}

function ruleCity(profile, rule) {
  return rule.kind === "trip" ? rule.city : profile[rule.kind];
}

export function scheduledCity(profile, day, isAvailable = Number.isSafeInteger) {
  const homeRules = profile.rules.filter((rule) => rule.kind === "home");
  const outsideHome = homeRules.length > 0 && !homeRules.some((rule) => matches(rule, day));
  const applicable = profile.rules.filter((rule) => isAvailable(ruleCity(profile, rule))
    && (rule.outsideHome ? outsideHome : matches(rule, day)));
  const rule = applicable.findLast((item) => item.kind === "trip")
    ?? applicable.findLast((item) => !item.annual)
    ?? applicable.at(-1);
  return rule ? ruleCity(profile, rule) : null;
}

export function activeOverride(account, now, isAvailable = Number.isSafeInteger) {
  if (account.override_until > now && isAvailable(account.override_city)) {
    return { city: account.override_city, expiresAt: account.override_until };
  }
  return null;
}

export function canonicalCityId(id, lookup) {
  return id == null ? id : lookup(id)?.id ?? id;
}

export function accountCities(account, lookup) {
  const { profile } = account;
  return {
    ...account,
    last_login_city: canonicalCityId(account.last_login_city, lookup),
    override_city: canonicalCityId(account.override_city, lookup),
    profile: {
      ...profile,
      home: canonicalCityId(profile.home, lookup),
      residence: canonicalCityId(profile.residence, lookup),
      rules: profile.rules.map((rule) => rule.kind === "trip" ? {
        ...rule, city: canonicalCityId(rule.city, lookup),
      } : rule),
    },
  };
}

export function mapCity(account, day, now, isAvailable = Number.isSafeInteger) {
  const { profile } = account;
  return activeOverride(account, now, isAvailable)?.city
    ?? scheduledCity(profile, day, isAvailable)
    ?? [account.last_login_city, profile.residence, profile.home].find(isAvailable)
    ?? null;
}
