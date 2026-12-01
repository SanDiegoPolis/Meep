const countries = new Intl.DisplayNames(["zh-CN"], { type: "region" });

function key(value) {
  return value.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function cityKey(value) {
  return key(value).replace(/市$/, "");
}

function canonicalTimeZone(zone) {
  return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
}

export function createCityCatalog(rows, timeZones) {
  const places = rows.map(([id, name, local, cc, region, codes, lat, lon, population, aliases, cityId = id]) => {
    const country = countries.of(cc);
    const city = { id, name: local || name, region, country, cc, lat, lon };
    const primary = [name, local].filter(Boolean).map(cityKey);
    const names = [...new Set([...primary, ...aliases.map(cityKey)])];
    const locationKey = key([city.name, region, country].filter(Boolean).join(" "));
    return { city, cityId, names, primary, locationKey, regionKeys: new Set([region, ...codes].map(key)), population };
  }).sort((a, b) => b.population - a.population);
  const index = places.filter(({ city, cityId }) => city.id === cityId);
  const byId = new Map(index.map(({ city }) => [city.id, city]));
  const byCountry = new Map();
  for (const entry of places) {
    const canonical = byId.get(entry.cityId);
    if (!canonical) continue;
    byId.set(entry.city.id, canonical);
    if (!byCountry.has(entry.city.cc)) byCountry.set(entry.city.cc, []);
    byCountry.get(entry.city.cc).push(entry);
  }
  const countryViews = new Map();
  const zoneAliases = new Map();
  for (const [zone, country] of Object.entries(timeZones)) {
    try {
      const alias = canonicalTimeZone(zone);
      zoneAliases.set(alias, !zoneAliases.has(alias) || zoneAliases.get(alias) === country ? country : null);
    } catch {
      // Keep the catalog name if this runtime's time zone data does not know it yet.
    }
  }

  return {
    get: (id) => byId.get(id) ?? null,
    nearest(lat, lon) {
      const radians = Math.PI / 180;
      const latitudeCosine = Math.cos(lat * radians);
      const maxDistanceKm = 40;
      const earthRadiusKm = 6371;
      let closest = null;
      let best = Math.sin(maxDistanceKm / (2 * earthRadiusKm)) ** 2;
      for (const { city, cityId } of places) {
        if (cityId == null) continue;
        const latitudePart = Math.sin((city.lat - lat) * radians / 2) ** 2;
        const longitudePart = Math.sin((city.lon - lon) * radians / 2) ** 2;
        const distance = latitudePart + latitudeCosine * Math.cos(city.lat * radians) * longitudePart;
        if (distance < best) {
          best = distance;
          closest = byId.get(cityId);
        }
      }
      return closest;
    },
    countryAtTimeZone(zone) {
      if (typeof zone !== "string" || !/^[A-Za-z0-9_+./-]{1,255}$/.test(zone)) return null;
      if (Object.hasOwn(timeZones, zone)) return timeZones[zone];
      if (zoneAliases.has(zone)) return zoneAliases.get(zone);
      try {
        return zoneAliases.get(canonicalTimeZone(zone)) ?? null;
      } catch (error) {
        if (error instanceof RangeError) return null;
        throw error;
      }
    },
    countryView(code) {
      const entries = byCountry.get(code);
      if (!entries) return null;
      if (!countryViews.has(code)) countryViews.set(code, boundsForCountry(code, entries.filter(({ city, cityId }) => city.id === cityId)));
      return countryViews.get(code);
    },
    search(query) {
      const needle = cityKey(query);
      if (!needle) return [];
      const exact = [];
      const alternate = [];
      const starts = [];
      const contains = [];
      for (const entry of index) {
        if (entry.primary.includes(needle)) exact.push(entry.city);
        else if (entry.names.includes(needle)) alternate.push(entry.city);
        else if (entry.names.some((name) => name.startsWith(needle))) starts.push(entry.city);
        else if (entry.locationKey.includes(needle)) contains.push(entry.city);
        if (exact.length === 12) break;
      }
      return [...exact, ...alternate, ...starts, ...contains].slice(0, 12);
    },
    detect(name, countryCode, region = "") {
      if (!name || !countryCode) return null;
      const candidates = byCountry.get(countryCode.toUpperCase()) ?? [];
      const needle = cityKey(name);
      const matches = candidates.filter((entry) => entry.names.includes(needle));
      const regionKey = key(region);
      const regional = matches.filter((entry) => regionKey && entry.regionKeys.has(regionKey));
      const pool = regional.length ? regional : matches;
      const primary = pool.filter((entry) => entry.primary.includes(needle));
      const primaryCities = primary.filter(({ city, cityId }) => city.id === cityId);
      const ids = new Set((primaryCities.length ? primaryCities : primary.length ? primary : pool).map(({ cityId }) => cityId));
      return ids.size === 1 ? ids.values().next().value : null;
    },
  };
}

function boundsForCountry(code, entries) {
  let south = Infinity;
  let north = -Infinity;
  const longitudes = [];
  for (const { city } of entries) {
    south = Math.min(south, city.lat);
    north = Math.max(north, city.lat);
    longitudes.push(city.lon);
  }
  longitudes.sort((a, b) => a - b);
  let largestGap = -1;
  let west;
  // Exclude the largest empty arc so countries at the date line have a local view.
  for (let i = 0; i < longitudes.length; i++) {
    const next = longitudes[i + 1] ?? longitudes[0] + 360;
    const gap = next - longitudes[i];
    if (gap <= largestGap) continue;
    largestGap = gap;
    west = longitudes[(i + 1) % longitudes.length];
  }
  return { code, name: countries.of(code), west, east: west + (360 - largestGap), south, north };
}
