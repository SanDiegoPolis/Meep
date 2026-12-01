import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { accountCities, activeOverride, canonicalCityId, scheduledCity } from "../server/location.js";
import { defaultSettings, HttpError, initialProfile } from "../server/profile.js";
import { digest, nonce, validNonce } from "../server/tokens.js";

const dayMs = 86_400_000;
const promptMs = 600_000;
const columns = `
  a.id, a.profile, a.profile_revision, a.last_login_city, a.last_login_session,
  a.override_city, a.override_until, '/api/avatars/' || a.id || '/' || v.revision AS display_avatar
`;
const fromAccounts = " FROM accounts a LEFT JOIN avatars v ON a.id = v.user_id";

function readAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    provider: "password",
    subject: row.id,
    profile: JSON.parse(row.profile),
    profileSnapshot: row.profile_revision,
    last_login_city: row.last_login_city,
    last_login_session: row.last_login_session,
    override_city: row.override_city,
    override_until: row.override_until,
    display_avatar: row.display_avatar,
  };
}

export function openHostedStore(db, cityAvailable) {
  const query = (sql, ...values) => values.length ? db.prepare(sql).bind(...values) : db.prepare(sql);
  const account = (row) => row ? accountCities(readAccount(row), cityAvailable) : null;

  async function settings() {
    const row = await query("SELECT value FROM site_settings WHERE id = 1").first();
    const saved = row ? JSON.parse(row.value) : {};
    return { ...defaultSettings, ...saved, visibility: { ...defaultSettings.visibility, ...saved.visibility } };
  }

  async function getSession(token, now) {
    if (!validNonce(token)) return null;
    const row = await query(`
      SELECT ${columns}, s.token_hash, s.observed_city, s.expected_city, s.prompt_until
      ${fromAccounts} JOIN sessions s ON a.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `, digest(token), now).first();
    return row ? { account: account(row), session: row } : null;
  }

  function prompt({ account: user, session }, day, now) {
    const observed = canonicalCityId(session.observed_city, cityAvailable);
    const expected = canonicalCityId(session.expected_city, cityAvailable);
    if (session.token_hash !== user.last_login_session || !(session.prompt_until > now)
      || observed === expected || !cityAvailable(observed)
      || scheduledCity(user.profile, day, cityAvailable) !== expected) return null;
    return { observed, expected };
  }

  function signInStatements(user, token, observation, now, day, previousToken) {
    const observed = cityAvailable(observation) ? canonicalCityId(observation, cityAvailable) : null;
    const hash = digest(token);
    const expected = scheduledCity(user.profile, day, cityAvailable);
    const needsPrompt = observed != null && expected != null && observed !== expected
      && activeOverride(user, now)?.city !== observed;
    const statements = [
      query(`UPDATE accounts SET last_login_city = COALESCE(?, last_login_city),
        last_login_session = ? WHERE id = ? AND profile_revision = ? AND password_hash = ?`,
      observed, hash, user.id, user.profileSnapshot, user.password_hash),
      query(`INSERT INTO sessions (token_hash, user_id, expires_at, observed_city, expected_city, prompt_until)
        SELECT ?, id, ?, ?, ?, ? FROM accounts WHERE id = ? AND last_login_session = ?`,
      hash, now + 30 * dayMs, needsPrompt ? observed : null, needsPrompt ? expected : null,
      needsPrompt ? now + promptMs : null, user.id, hash),
      query(`DELETE FROM sessions WHERE token_hash IN
        (SELECT token_hash FROM sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT 100)`, now),
    ];
    if (validNonce(previousToken)) {
      statements.push(query(`DELETE FROM sessions WHERE token_hash = ?
        AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)`, digest(previousToken), hash));
    }
    return statements;
  }

  async function passwordCredential(username) {
    return query("SELECT id AS subject, password_hash AS hash FROM accounts WHERE username = ?", username).first();
  }

  return {
    settings,
    async claimReleaseAnnouncement(sessionHash, tag, now) {
      const result = await query(`
        INSERT INTO release_announcements (user_id, release_tag)
        SELECT user_id, ? FROM sessions WHERE token_hash = ? AND expires_at > ?
        ON CONFLICT (user_id, release_tag) DO NOTHING
      `, tag, sessionHash, now).run();
      return result.meta.changes === 1;
    },
    getSession,
    prompt,
    passwordCredential,
    bindings: () => ({ email: null, phone: null, qq: false, mua: false }),

    async claimPasswordAttempt(key, now, limit, duration) {
      const results = await db.batch([
        query(`DELETE FROM auth_attempts WHERE attempt_key IN
          (SELECT attempt_key FROM auth_attempts WHERE expires_at <= ? ORDER BY expires_at LIMIT 100)`, now),
        query(`INSERT INTO auth_attempts VALUES (?, 1, ?)
          ON CONFLICT(attempt_key) DO UPDATE SET
            count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
            expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
          WHERE expires_at <= ? OR count < ?`, digest(key), now + duration, now, now, now, limit),
      ]);
      return results[1].meta.changes === 1;
    },

    async clearPasswordAttempts(key) {
      await query("DELETE FROM auth_attempts WHERE attempt_key = ?", digest(key)).run();
    },

    async registerUsername({ username, nickname, hash }, observation, now, day, previousToken) {
      const id = randomUUID();
      const profile = { ...initialProfile(nickname), status: "available" };
      const revision = randomUUID();
      const token = nonce();
      const user = { id, profile, profileSnapshot: revision, password_hash: hash };
      const [created] = await db.batch([
        query(`INSERT INTO accounts (id, username, password_hash, profile, profile_revision)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING`,
        id, username, hash, JSON.stringify(profile), revision),
        ...signInStatements(user, token, observation, now, day, previousToken),
      ]);
      if (created.meta.changes !== 1) throw new HttpError(409, "该用户名已被使用。");
      return token;
    },

    async signIn(identity, observation, now, day, previousToken) {
      const row = await query(`SELECT ${columns}, a.password_hash ${fromAccounts} WHERE a.id = ?`, identity.subject).first();
      if (!row || row.password_hash !== identity.passwordHash) throw new HttpError(401, "登录已失效，请重试。");
      const token = nonce();
      const user = { ...account(row), password_hash: row.password_hash };
      const [updated] = await db.batch(signInStatements(user, token, observation, now, day, previousToken));
      if (updated.meta.changes !== 1) throw new HttpError(409, "账号资料已更新，请重试。");
      return token;
    },

    async signOut(token) {
      if (validNonce(token)) await query("DELETE FROM sessions WHERE token_hash = ?", digest(token)).run();
    },

    async visibleAccounts(includeHidden = false) {
      const where = includeHidden ? "" : " WHERE json_extract(a.profile, '$.status') != 'hidden'";
      const result = await query(`SELECT ${columns} ${fromAccounts}${where}`).all();
      return result.results.map(account);
    },

    async uploadedAvatar(id, revision) {
      const row = await query(`SELECT ${columns}, v.image ${fromAccounts}
        WHERE a.id = ? AND v.revision = ?`, id, revision).first();
      return row ? { ...account(row), image: Buffer.from(row.image, "base64") } : null;
    },

    async saveProfile(id, profile, day, image, previousRevision) {
      const revision = randomUUID();
      const statements = [
        query("UPDATE accounts SET profile = ?, profile_revision = ? WHERE id = ? AND profile_revision = ?",
          JSON.stringify(profile), revision, id, previousRevision),
        query(`UPDATE sessions SET observed_city = NULL, expected_city = NULL, prompt_until = NULL
          WHERE user_id = ? AND expected_city IS NOT ?
          AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND profile_revision = ?)`,
        id, scheduledCity(profile, day, cityAvailable) ?? null, id, revision),
      ];
      if (image) {
        statements.push(query(`INSERT INTO avatars (user_id, revision, image)
          SELECT id, ?, ? FROM accounts WHERE id = ? AND profile_revision = ?
          ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, image = excluded.image`,
        randomUUID(), image.toString("base64"), id, revision));
      }
      statements.push(query(`SELECT ${columns} ${fromAccounts} WHERE a.id = ?`, id));
      const results = await db.batch(statements);
      if (results[0].meta.changes !== 1) throw new HttpError(409, "资料已更新，请刷新页面后重试。");
      return account(results.at(-1).results[0]);
    },

    async saveSettings(value) {
      await query(`INSERT INTO site_settings VALUES (1, ?)
        ON CONFLICT(id) DO UPDATE SET value = excluded.value`, JSON.stringify(value)).run();
    },

    async answerPrompt(token, accepted, day, now) {
      const context = await getSession(token, now);
      const pending = context && prompt(context, day, now);
      const expired = () => new HttpError(409, "这条地点提示已处理或已过期。");
      if (!pending) throw expired();
      const { account: user, session } = context;
      const pendingSession = "SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ? AND prompt_until > ?";
      const statements = [];
      if (accepted) {
        statements.push(query(`UPDATE accounts SET override_city = ?, override_until = ?
          WHERE id = ? AND profile_revision = ? AND last_login_session = ? AND EXISTS (${pendingSession})`,
        pending.observed, now + (await settings()).overrideDays * dayMs, user.id, user.profileSnapshot,
        session.token_hash, session.token_hash, now, now));
      }
      statements.push(query(`UPDATE sessions SET observed_city = NULL, expected_city = NULL, prompt_until = NULL
        WHERE token_hash = ? AND expires_at > ? AND prompt_until > ?
        AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND profile_revision = ? AND last_login_session = ?)`,
      session.token_hash, now, now, user.id, user.profileSnapshot, session.token_hash));
      const results = await db.batch(statements);
      if (results.at(-1).meta.changes !== 1) throw expired();
    },

    async endOverride(id) {
      await query("UPDATE accounts SET override_city = NULL, override_until = NULL WHERE id = ?", id).run();
    },
  };
}
