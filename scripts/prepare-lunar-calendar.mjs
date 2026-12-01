import { writeFile } from "node:fs/promises";

const years = Array.from({ length: 200 }, (_, offset) => offset + 1901);
const annualPrefix = "https://www.hko.gov.hk/en/gts/time/calendar/text/files/T";
const monthStart = /^[ \t]*(\d{4})\/(\d{1,2})\/(\d{1,2})[ \t]+(\d{1,2})(?:st|nd|rd|th)[ \t]+Lunar[ \t]+Month\b/gim;
const data = new Map();
let index = 0;

await Promise.all(Array.from({ length: 10 }, async () => {
  while (index < years.length) {
    const year = years[index++];
    const url = annualPrefix + year + "e.txt";
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch(url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
      if (response?.ok) break;
    }
    if (!response?.ok) throw new Error("Could not download HKO calendar for " + year);
    const entries = [...(await response.text()).matchAll(monthStart)].map(([, solarYear, month, day, lunarMonth]) => [
      [solarYear, month.padStart(2, "0"), day.padStart(2, "0")].join("-"), Number(lunarMonth),
    ]);
    if ((entries.length !== 12 && entries.length !== 13) || entries.some(([day, month]) =>
      !day.startsWith(String(year)) || month < 1 || month > 12)) {
      throw new Error("Unexpected HKO calendar data for " + year);
    }
    data.set(year, entries);
  }
}));

const lines = [];
let previousDay;
let previousMonth;
for (const year of years) {
  const entries = [];
  for (const [day, month] of data.get(year)) {
    const gap = (Date.parse(day) - Date.parse(previousDay)) / 86_400_000;
    if (previousDay && (gap < 29 || gap > 30 || (month !== previousMonth && month !== previousMonth % 12 + 1))) {
      throw new Error("Invalid lunar month sequence at " + day);
    }
    entries.push(JSON.stringify([day, month === previousMonth ? -month : month]));
    previousDay = day;
    previousMonth = month;
  }
  lines.push("  " + entries.join(",") + ",");
}

await writeFile(new URL("../server/data/lunar-months.js", import.meta.url), [
  "// Month starts derived from the Hong Kong Observatory's Gregorian–Lunar Calendar Conversion Table.",
  "// Source: https://www.hko.gov.hk/en/gts/time/conversion.htm",
  "// Data: Government of the Hong Kong SAR, Hong Kong Observatory, and DATA.GOV.HK.",
  "// Negative month numbers mark leap months.",
  "export const lunarMonthStarts = [", ...lines, "];", "",
].join("\n"));
