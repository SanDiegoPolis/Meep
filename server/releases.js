const repo = "SanDiegoPolis/Meep";
const endpoint = "https://api.github.com/repos/" + repo + "/releases/latest";
const cacheTime = 5 * 60_000;
const retryDelay = 60_000;

export function createReleaseFeed({ request = fetch, clock = Date.now } = {}) {
  let release = null;
  let etag;
  let nextCheck = 0;

  return async () => {
    if (clock() < nextCheck) return release;
    const headers = { Accept: "application/vnd.github+json", "User-Agent": "Meep-Release-Announcements" };
    if (etag) headers["If-None-Match"] = etag;
    try {
      const response = await request(endpoint, { headers, signal: AbortSignal.timeout(4000) });
      if (response.status === 404) {
        release = null;
        etag = undefined;
      } else if (response.status !== 304) {
        if (!response.ok) throw new Error("GitHub Release lookup failed");
        release = announcement(await response.json());
        etag = response.headers.get("etag");
      }
      nextCheck = clock() + cacheTime;
    } catch {
      nextCheck = clock() + retryDelay;
    }
    return release;
  };
}

function announcement({ tag_name: tag, draft, prerelease, body }) {
  if (draft || prerelease || typeof tag !== "string" || !tag.trim() || tag.length > 255) return null;
  const notes = typeof body === "string" ? body.slice(0, 6000).split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
    .filter((line) => line && !/^(?:#|\x60{3}|~~~|\*\*Full Changelog)/i.test(line))
    .slice(0, 5).map((line) => line.length > 200 ? line.slice(0, 199) + "…" : line) : [];
  return { tag, notes, url: "https://github.com/" + repo + "/releases/tag/" + encodeURIComponent(tag) };
}
