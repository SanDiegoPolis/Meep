const repo = "SanDiegoPolis/Meep";
const endpoint = "https://api.github.com/repos/" + repo + "/releases";
const cacheTime = 5 * 60_000;
const retryDelay = 60_000;

// The feed is newest first. Stop at the latest previously delivered release.
// On the first visit with no matching history, deliver only the newest release.
export const claimReleaseAnnouncementsSql = `
  WITH active_account AS (
    SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?
  ),
  release_order AS (
    SELECT CAST(key AS INTEGER) AS position, value AS tag FROM json_each(?)
  ),
  latest_seen AS (
    SELECT MIN(release_order.position) AS position
    FROM active_account JOIN release_announcements USING (user_id)
    JOIN release_order ON release_order.tag = release_announcements.release_tag
  )
  INSERT INTO release_announcements (user_id, release_tag)
  SELECT active_account.user_id, release_order.tag FROM active_account, release_order, latest_seen
  WHERE release_order.position < COALESCE(latest_seen.position, 1)
  ON CONFLICT (user_id, release_tag) DO NOTHING
  RETURNING release_tag
`;

export function createReleaseFeed({ request = fetch, clock = Date.now } = {}) {
  let releases = [];
  let etag;
  let nextCheck = 0;
  let pending;

  return () => {
    if (clock() < nextCheck) return Promise.resolve(releases);
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  };

  async function refresh() {
    const headers = { Accept: "application/vnd.github+json", "User-Agent": "Meep-Release-Announcements" };
    const signal = AbortSignal.timeout(4000);
    if (etag) headers["If-None-Match"] = etag;
    try {
      const first = await request(endpoint + "?per_page=100&page=1", { headers, signal });
      if (first.status === 404) {
        releases = [];
        etag = undefined;
      } else if (first.status !== 304) {
        const items = await releasePage(first);
        const paginated = hasMore(first);
        delete headers["If-None-Match"];
        let response = first;
        for (let page = 2; hasMore(response); page++) {
          response = await request(endpoint + "?per_page=100&page=" + page, { headers, signal });
          items.push(...await releasePage(response));
        }
        items.sort((a, b) => publishedAt(b) - publishedAt(a));
        const seen = new Set();
        releases = items.map(announcement).filter((release) => {
          if (!release || seen.has(release.tag)) return false;
          seen.add(release.tag);
          return true;
        });
        etag = paginated ? undefined : first.headers.get("etag");
      }
      nextCheck = clock() + cacheTime;
    } catch {
      nextCheck = clock() + retryDelay;
    }
    return releases;
  }
}

async function releasePage(response) {
  if (!response.ok) throw new Error("GitHub Release lookup failed");
  const items = await response.json();
  if (!Array.isArray(items)) throw new Error("GitHub Release list is invalid");
  return items;
}

function hasMore(response) {
  return /;\s*rel="next"/i.test(response.headers.get("link") ?? "");
}

function publishedAt(release) {
  return Date.parse(release.published_at ?? release.created_at) || 0;
}

function announcement({ tag_name: tag, draft, prerelease, body }) {
  if (draft || prerelease || typeof tag !== "string" || !tag.trim() || tag.length > 255) return null;
  const notes = typeof body === "string" ? body.slice(0, 6000).split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
    .filter((line) => line && !/^(?:#|\x60{3}|~~~|\*\*Full Changelog)/i.test(line))
    .slice(0, 5).map((line) => line.length > 200 ? line.slice(0, 199) + "…" : line) : [];
  return { tag, notes, url: "https://github.com/" + repo + "/releases/tag/" + encodeURIComponent(tag) };
}
