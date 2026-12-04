import { randomUUID } from "node:crypto";
import { digest, nonce, validNonce } from "./tokens.js";
import { claimReleaseAnnouncementsSql } from "./releases.js";
import { DatabaseSync } from "node:sqlite";
import { accountCities, activeOverride, canonicalCityId, scheduledCity } from "./location.js";
import { defaultSettings, HttpError, initialProfile, maxScheduleRules } from "./profile.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PROMPT_MS = 10 * 60 * 1000;

export { digest, nonce, validNonce } from "./tokens.js";

const bindingConflict = () => new HttpError(409, "该登录方式已绑定到账号，无法重复绑定。");

export function openStore(file, cityAvailable = Number.isSafeInteger) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      subject TEXT NOT NULL,
      avatar TEXT,
      profile TEXT NOT NULL,
      last_login_city INTEGER,
      last_login_session TEXT,
      override_city INTEGER,
      override_until INTEGER,
      UNIQUE (provider, subject)
    );
    CREATE TABLE IF NOT EXISTS profile_avatars (
      user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      revision TEXT NOT NULL,
      image BLOB,
      qq_url TEXT,
      CHECK ((image IS NULL) <> (qq_url IS NULL))
    );
    CREATE TABLE IF NOT EXISTS password_credentials (
      user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS password_identifiers (
      identifier TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL REFERENCES password_credentials(user_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS verified_identifiers (
      identifier TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS linked_oauth (
      provider TEXT NOT NULL CHECK(provider IN ('qq', 'mua')),
      subject TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      PRIMARY KEY (provider, subject),
      UNIQUE (user_id, provider)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      observed_city INTEGER,
      expected_city INTEGER,
      prompt_until INTEGER
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS oauth_account_merges (
      session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
      source_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      verified_identifier TEXT
    );
    CREATE TABLE IF NOT EXISTS release_announcements (
      user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      release_tag TEXT NOT NULL,
      PRIMARY KEY (user_id, release_tag)
    );
    CREATE TABLE IF NOT EXISTS oauth_states (
      state_hash TEXT PRIMARY KEY,
      browser_hash TEXT NOT NULL,
      provider TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      verifier TEXT,
      avatar_session_hash TEXT,
      bind_session_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS site_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings TEXT NOT NULL
    );
  `);
  db.prepare("INSERT OR IGNORE INTO site_settings VALUES (1, ?)").run(JSON.stringify(defaultSettings));

  function transaction(operation) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function account(row) {
    return row ? accountCities({ ...row, profile: JSON.parse(row.profile) }, cityAvailable) : null;
  }

  transaction(() => {
    const columns = db.prepare("PRAGMA table_info(oauth_states)").all().map(({ name }) => name);
    if (!columns.includes("avatar_session_hash")) {
      db.exec("ALTER TABLE oauth_states ADD COLUMN avatar_session_hash TEXT");
    }
    if (!columns.includes("bind_session_hash")) db.exec("ALTER TABLE oauth_states ADD COLUMN bind_session_hash TEXT");

    const mergeColumns = db.prepare("PRAGMA table_info(oauth_account_merges)").all().map(({ name }) => name);
    if (!mergeColumns.includes("verified_identifier")) {
      db.exec("ALTER TABLE oauth_account_merges ADD COLUMN verified_identifier TEXT");
    }
  });

  const accountsWithAvatars = `
    SELECT accounts.*, COALESCE(qq_url, '/api/avatars/' || user_id || '/' || revision, accounts.avatar) AS display_avatar
    FROM accounts LEFT JOIN profile_avatars ON profile_avatars.user_id = accounts.id
  `;
  const accountById = db.prepare(accountsWithAvatars + " WHERE accounts.id = ?");
  const claimReleases = db.prepare(claimReleaseAnnouncementsSql);
  const setAvatar = db.prepare(`
    INSERT INTO profile_avatars (user_id, revision, image, qq_url) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, image = excluded.image, qq_url = excluded.qq_url
  `);

  function settings() {
    const saved = JSON.parse(db.prepare("SELECT settings FROM site_settings WHERE id = 1").get().settings);
    return { ...saved, visibility: { ...defaultSettings.visibility, ...saved.visibility } };
  }

  function getSession(token, now) {
    if (!validNonce(token)) return null;
    const session = db.prepare("SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?").get(digest(token), now);
    if (!session) return null;
    return { session, account: account(accountById.get(session.user_id)) };
  }

  function prompt(context, day, now) {
    const { account: user, session } = context;
    if (session.token_hash !== user.last_login_session || session.prompt_until <= now) return null;
    const observed = canonicalCityId(session.observed_city, cityAvailable);
    const expected = canonicalCityId(session.expected_city, cityAvailable);
    if (observed === expected || !cityAvailable(observed)
      || scheduledCity(user.profile, day, cityAvailable) !== expected) return null;
    return { observed, expected };
  }

  const insertAccount = db.prepare(`
    INSERT INTO accounts (id, provider, subject, avatar, profile, last_login_city)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, subject) DO NOTHING
  `);
  const passwordCredential = db.prepare(`
    SELECT accounts.subject, password_credentials.user_id, password_credentials.hash
    FROM password_identifiers
    JOIN password_credentials USING (user_id)
    JOIN accounts ON accounts.id = password_credentials.user_id
    WHERE identifier = ?
  `);
  const verifiedIdentifier = db.prepare("SELECT user_id FROM verified_identifiers WHERE identifier = ?");
  const insertVerified = db.prepare("INSERT INTO verified_identifiers VALUES (?, ?)");
  const accountByIdentity = db.prepare("SELECT * FROM accounts WHERE provider = ? AND subject = ?");
  const linkedOAuth = db.prepare("SELECT user_id FROM linked_oauth WHERE provider = ? AND subject = ?");
  const linkedSubject = db.prepare("SELECT subject FROM linked_oauth WHERE user_id = ? AND provider = ?");
  const contacts = db.prepare(`
    SELECT identifier FROM verified_identifiers WHERE user_id = ?
    UNION SELECT identifier FROM password_identifiers
      WHERE user_id = ? AND (instr(identifier, '@') > 0 OR substr(identifier, 1, 1) = '+')
  `);

  const extraPreviewContact = `
    NOT EXISTS (SELECT 1 FROM password_identifiers p WHERE p.identifier = v.identifier AND p.user_id = v.user_id)
    AND NOT EXISTS (
      SELECT 1 FROM accounts a WHERE a.id = v.user_id AND a.provider = 'verified'
        AND v.rowid = (SELECT MIN(rowid) FROM verified_identifiers WHERE user_id = a.id)
    )
  `;
  const previewContacts = db.prepare(`
    SELECT v.identifier FROM verified_identifiers v WHERE v.user_id = ? AND ${extraPreviewContact}
  `);

  function oauthSubject(user, provider) {
    return user.provider === provider ? user.subject : linkedSubject.get(user.id, provider)?.subject;
  }

  function bindings(user) {
    const result = { email: null, phone: null, qq: Boolean(oauthSubject(user, "qq")), mua: Boolean(oauthSubject(user, "mua")) };
    for (const { identifier } of contacts.all(user.id, user.id)) {
      const at = identifier.indexOf("@");
      if (at >= 0) result.email ??= Array.from(identifier)[0] + "•••" + identifier.slice(at);
      else result.phone ??= "••••" + identifier.slice(-4);
    }
    return result;
  }

  function previewUnbindable(user) {
    const verified = previewContacts.all(user.id);
    return {
      email: verified.some(({ identifier }) => identifier.includes("@")),
      phone: verified.some(({ identifier }) => identifier.startsWith("+")),
      qq: Boolean(linkedSubject.get(user.id, "qq")),
      mua: Boolean(linkedSubject.get(user.id, "mua")),
    };
  }

  function accountForIdentity(provider, subject) {
    const linked = linkedOAuth.get(provider, subject);
    return account(linked ? accountById.get(linked.user_id) : accountByIdentity.get(provider, subject));
  }

  const passwordByAccount = db.prepare("SELECT 1 FROM password_credentials WHERE user_id = ?");
  const contactChannel = (identifier) => identifier.includes("@") ? "email" : "phone";
  const hasContact = (user, channel) => contacts.all(user.id, user.id)
    .some(({ identifier }) => contactChannel(identifier) === channel);

  function canMergeOAuth(current, source, provider, admins) {
    return (provider === "qq" || provider === "mua")
      && source.provider === provider
      && !admins.has(source.provider + ":" + source.subject)
      && !oauthSubject(current, provider)
      && !contacts.get(source.id, source.id)
      && !linkedSubject.get(source.id, provider === "mua" ? "qq" : "mua")
      && !passwordByAccount.get(source.id);
  }

  function canMergeContact(current, source, identifier, admins) {
    if (source.provider !== "verified" || admins.has(source.provider + ":" + source.subject)
        || hasContact(current, contactChannel(identifier))
        || oauthSubject(source, "qq") || oauthSubject(source, "mua") || passwordByAccount.get(source.id)) {
      return false;
    }
    const identifiers = contacts.all(source.id, source.id);
    return identifiers.length === 1 && identifiers[0].identifier === identifier
      && verifiedIdentifier.get(identifier)?.user_id === source.id;
  }

  const clearAccountMerge = db.prepare("DELETE FROM oauth_account_merges WHERE session_hash = ? RETURNING verified_identifier");
  const expireAccountMerges = db.prepare("DELETE FROM oauth_account_merges WHERE expires_at <= ?");
  const saveAccountMerge = db.prepare(`
    INSERT INTO oauth_account_merges (session_hash, source_id, expires_at, verified_identifier) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_hash) DO UPDATE SET source_id = excluded.source_id, expires_at = excluded.expires_at,
      verified_identifier = excluded.verified_identifier
  `);

  function queueAccountMerge(sessionHash, sourceId, now, identifier = null) {
    expireAccountMerges.run(now);
    saveAccountMerge.run(sessionHash, sourceId, now + PROMPT_MS, identifier);
    return "merge";
  }

  function pendingAccountMerge(sessionHash, now, admins) {
    const row = db.prepare(`
      SELECT s.user_id, m.source_id, m.verified_identifier FROM oauth_account_merges m
      JOIN sessions s ON s.token_hash = m.session_hash
      WHERE m.session_hash = ? AND m.expires_at > ? AND s.expires_at > ?
    `).get(sessionHash, now, now);
    if (!row) throw new HttpError(409, "本次合并已处理或过期，请重新发起绑定。");

    const current = account(accountById.get(row.user_id));
    const source = account(accountById.get(row.source_id));
    const identifier = row.verified_identifier;
    const allowed = identifier ? canMergeContact(current, source, identifier, admins)
      : canMergeOAuth(current, source, source.provider, admins);
    if (!allowed) throw bindingConflict();
    const profiles = [current, source].map((user) => [
      user.id, user.profile, user.display_avatar, user.last_login_city, user.override_city, user.override_until,
    ]);
    const revision = digest(JSON.stringify(identifier ? [identifier, profiles] : profiles));
    return { current, source, revision, identifier, provider: identifier ? contactChannel(identifier) : source.provider };
  }

  function combinedRules(primary, secondary) {
    const tripKey = ({ city, annual, start, end }) => JSON.stringify([city, annual, start, end]);
    const seen = new Set(primary.filter((rule) => rule.kind === "trip").map(tripKey));
    const additional = secondary.filter((rule) => {
      if (rule.kind !== "trip") return false;
      const key = tripKey(rule);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [...additional, ...primary];
  }

  function recordSignIn(user, avatar, observation, now, day, previousToken) {
    const observedCity = cityAvailable(observation) ? canonicalCityId(observation, cityAvailable) : null;
    const token = nonce();
    const tokenHash = digest(token);
    const expected = scheduledCity(user.profile, day, cityAvailable);
    const needsPrompt = observedCity && expected && observedCity !== expected
      && activeOverride(user, now)?.city !== observedCity;
    db.prepare(`
      UPDATE accounts SET last_login_city = COALESCE(?, last_login_city),
        last_login_session = ?, avatar = COALESCE(?, avatar) WHERE id = ?
    `).run(observedCity, tokenHash, avatar ?? null, user.id);
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
    if (validNonce(previousToken)) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(digest(previousToken));
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)").run(
      tokenHash, user.id, now + 30 * DAY_MS,
      needsPrompt ? observedCity : null, needsPrompt ? expected : null, needsPrompt ? now + PROMPT_MS : null,
    );
    return token;
  }

  function signInWithStatus(identity, observation, now, day, previousToken) {
    return transaction(() => {
      let user = accountForIdentity(identity.provider, identity.subject);
      const newMember = !user;
      if (identity.provider === "password") {
        const credential = db.prepare(`
          SELECT hash FROM password_credentials JOIN accounts ON accounts.id = user_id
          WHERE provider = 'password' AND subject = ?
        `).get(identity.subject);
        if (!credential || credential.hash !== identity.passwordHash) {
          throw new HttpError(401, "登录已失效，请重试。");
        }
      } else if (!user) {
        insertAccount.run(randomUUID(), identity.provider, identity.subject, identity.avatar,
          JSON.stringify(initialProfile(identity.nickname)), null);
        user = accountForIdentity(identity.provider, identity.subject);
      }
      const avatar = user.provider === identity.provider ? identity.avatar : null;
      return { token: recordSignIn(user, avatar, observation, now, day, previousToken), newMember };
    });
  }

  function insertPasswordAccount(identifiers, hash, profile = initialProfile()) {
    const id = randomUUID();
    insertAccount.run(id, "password", id, null, JSON.stringify(profile), null);
    db.prepare("INSERT INTO password_credentials VALUES (?, ?)").run(id, hash);
    const insertIdentifier = db.prepare("INSERT INTO password_identifiers VALUES (?, ?)");
    for (const identifier of identifiers) insertIdentifier.run(identifier, id);
    return id;
  }

  function registerUsername({ username, nickname, hash }, observation, now, day, previousToken) {
    return transaction(() => {
      if (passwordCredential.get(username)) throw new HttpError(409, "该用户名已被使用。");
      const profile = { ...initialProfile(nickname), status: "available" };
      const id = insertPasswordAccount([username], hash, profile);
      return recordSignIn(account(accountById.get(id)), null, observation, now, day, previousToken);
    });
  }

  function signInVerifiedWithStatus(identifier, observation, now, day, previousToken) {
    return transaction(() => {
      const existing = verifiedIdentifier.get(identifier);
      let id = existing?.user_id ?? passwordCredential.get(identifier)?.user_id;
      const newMember = !id;
      if (newMember) {
        id = randomUUID();
        insertAccount.run(id, "verified", id, null, JSON.stringify(initialProfile()), null);
      }
      if (!existing) insertVerified.run(identifier, id);
      const token = recordSignIn(account(accountById.get(id)), null, observation, now, day, previousToken);
      return { token, newMember };
    });
  }

  return {
    settings,
    claimReleaseAnnouncement(sessionHash, tag, now) {
      return Boolean(claimReleases.get(sessionHash, now, JSON.stringify([tag])));
    },
    claimReleaseAnnouncements(sessionHash, tags, now) {
      return claimReleases.all(sessionHash, now, JSON.stringify(tags)).map(({ release_tag }) => release_tag);
    },
    signIn: (...args) => signInWithStatus(...args).token,
    signInWithStatus,
    registerUsername,
    signInVerified: (...args) => signInVerifiedWithStatus(...args).token,
    signInVerifiedWithStatus,
    bindings,
    oauthSubject,
    previewUnbindable,
    unbindPreview(user, channel, sessionHash) {
      transaction(() => {
        if (!previewUnbindable(user)[channel]) throw new HttpError(409, "当前没有可解绑的测试绑定。");
        if (channel === "qq" || channel === "mua") {
          db.prepare("DELETE FROM linked_oauth WHERE user_id = ? AND provider = ?").run(user.id, channel);
          db.prepare("DELETE FROM oauth_states WHERE bind_session_hash = ? AND provider = ?").run(sessionHash, channel);
          db.prepare("DELETE FROM oauth_account_merges WHERE session_hash = ?").run(sessionHash);
        } else {
          db.prepare(`
            DELETE FROM verified_identifiers AS v
            WHERE v.user_id = ? AND (instr(v.identifier, '@') > 0) = ? AND ${extraPreviewContact}
          `).run(user.id, Number(channel === "email"));
        }
      });
    },
    resetPreviewBindings() {
      transaction(() => db.exec(`
        DELETE FROM linked_oauth;
        DELETE FROM verified_identifiers AS v WHERE ${extraPreviewContact};
        DELETE FROM oauth_states WHERE bind_session_hash IS NOT NULL;
        DELETE FROM oauth_account_merges;
      `));
    },
    bindContact(user, channel, identifier, { sessionHash, now, admins }) {
      return transaction(() => {
        clearAccountMerge.get(sessionHash);
        const owner = verifiedIdentifier.get(identifier) ?? passwordCredential.get(identifier);
        if (owner?.user_id === user.id) return "ok";
        if (owner) {
          const source = account(accountById.get(owner.user_id));
          if (canMergeContact(user, source, identifier, admins)) {
            return queueAccountMerge(sessionHash, source.id, now, identifier);
          }
          throw bindingConflict();
        }
        if (hasContact(user, channel)) throw bindingConflict();
        insertVerified.run(identifier, user.id);
        return "ok";
      });
    },
    bindOAuth(user, { provider, subject }, { sessionHash, now, admins } = {}) {
      return transaction(() => {
        const owner = accountForIdentity(provider, subject);
        if (owner?.id === user.id) return "ok";
        if (owner && sessionHash && canMergeOAuth(user, owner, provider, admins)) {
          return queueAccountMerge(sessionHash, owner.id, now);
        }
        if (owner || oauthSubject(user, provider)) throw bindingConflict();
        db.prepare("INSERT INTO linked_oauth VALUES (?, ?, ?)").run(provider, subject, user.id);
        return "ok";
      });
    },
    pendingAccountMerge,
    cancelAccountMerge(sessionHash) {
      return Boolean(clearAccountMerge.get(sessionHash)?.verified_identifier);
    },
    mergeAccount(sessionHash, choice, revision, now, admins) {
      return transaction(() => {
        const plan = pendingAccountMerge(sessionHash, now, admins);
        if (plan.revision !== revision) throw new HttpError(409, "资料已更新，请重新打开合并预览。");
        const { current, source, identifier } = plan;
        const useSource = choice === "source";
        const primary = useSource ? source : current;
        const secondary = useSource ? current : source;
        const rules = combinedRules(primary.profile.rules, secondary.profile.rules);
        if (rules.length > maxScheduleRules) {
          throw new HttpError(409, "合并后的地点时段超过 " + maxScheduleRules + " 条，请先删减外出计划。");
        }

        db.prepare(`
          UPDATE accounts SET profile = ?, avatar = ?, last_login_city = ?, override_city = ?, override_until = ?
          WHERE id = ?
        `).run(JSON.stringify({ ...primary.profile, rules }), primary.avatar,
          primary.last_login_city ?? secondary.last_login_city, primary.override_city, primary.override_until, current.id);
        if (useSource) {
          db.prepare("DELETE FROM profile_avatars WHERE user_id = ?").run(current.id);
          db.prepare("UPDATE profile_avatars SET user_id = ?, revision = ? WHERE user_id = ?")
            .run(current.id, randomUUID(), source.id);
        }
        db.prepare(`
          INSERT OR IGNORE INTO release_announcements (user_id, release_tag)
          SELECT ?, release_tag FROM release_announcements WHERE user_id = ?
        `).run(current.id, source.id);
        if (identifier) {
          // Keep the destination's original verified sign-in first for preview unbinding.
          db.prepare("DELETE FROM verified_identifiers WHERE identifier = ? AND user_id = ?").run(identifier, source.id);
          insertVerified.run(identifier, current.id);
        } else {
          db.prepare("INSERT INTO linked_oauth VALUES (?, ?, ?)").run(source.provider, source.subject, current.id);
        }
        db.prepare("DELETE FROM accounts WHERE id = ?").run(source.id);
        db.prepare("UPDATE sessions SET observed_city = NULL, expected_city = NULL, prompt_until = NULL WHERE user_id = ?")
          .run(current.id);
      });
    },
    passwordLoginChannels() {
      const { email, phone } = db.prepare(`
        SELECT
          EXISTS (SELECT 1 FROM password_identifiers WHERE instr(identifier, '@') > 0) AS email,
          EXISTS (SELECT 1 FROM password_identifiers WHERE substr(identifier, 1, 1) = '+' AND instr(identifier, '@') = 0) AS phone
      `).get();
      return { email: Boolean(email), phone: Boolean(phone) };
    },
    passwordCredential: (identifier) => passwordCredential.get(identifier),
    createPasswordAccount(identifiers, hash) {
      return transaction(() => {
        if (identifiers.some((identifier) => passwordCredential.get(identifier) || verifiedIdentifier.get(identifier))) {
          throw new Error("该邮箱或手机号已开通。");
        }
        return insertPasswordAccount(identifiers, hash);
      });
    },
    resetPassword(identifier, hash) {
      return transaction(() => {
        const credential = passwordCredential.get(identifier);
        if (!credential) throw new Error("找不到对应的密码账号。");
        db.prepare("UPDATE password_credentials SET hash = ? WHERE user_id = ?").run(hash, credential.user_id);
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(credential.user_id);
        return credential.subject;
      });
    },
    getSession,
    prompt,
    close: () => db.close(),
    rememberOAuth(state, browser, provider, verifier, now, { avatarSession, bindSession } = {}) {
      db.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").run(now);
      db.prepare(`
        INSERT INTO oauth_states (state_hash, browser_hash, provider, expires_at, verifier, avatar_session_hash, bind_session_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(digest(state), digest(browser), provider, now + PROMPT_MS, verifier ?? null, avatarSession ?? null, bindSession ?? null);
    },
    takeOAuth(state, browser, provider, now) {
      if (!validNonce(state) || !validNonce(browser)) return null;
      return db.prepare(`
        DELETE FROM oauth_states WHERE state_hash = ? AND browser_hash = ?
          AND provider = ? AND expires_at > ? RETURNING verifier, avatar_session_hash, bind_session_hash
      `).get(digest(state), digest(browser), provider, now);
    },
    signOut(token) {
      if (validNonce(token)) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(digest(token));
    },
    visibleAccounts(includeHidden = false) {
      return db.prepare(accountsWithAvatars + (includeHidden ? "" : " WHERE json_extract(profile, '$.status') != 'hidden'"))
        .all().map(account);
    },
    uploadedAvatar(id, revision) {
      return account(db.prepare(`
        SELECT accounts.*, image FROM profile_avatars JOIN accounts ON accounts.id = profile_avatars.user_id
        WHERE user_id = ? AND revision = ? AND image IS NOT NULL
      `).get(id, revision));
    },
    syncQQAvatar(id, url) {
      setAvatar.run(id, randomUUID(), null, url);
    },
    saveProfile(id, profile, day, image) {
      return transaction(() => {
        db.prepare("UPDATE accounts SET profile = ? WHERE id = ?").run(JSON.stringify(profile), id);
        if (image) setAvatar.run(id, randomUUID(), image, null);
        db.prepare(`
          UPDATE sessions SET observed_city = NULL, expected_city = NULL, prompt_until = NULL
          WHERE user_id = ? AND expected_city IS NOT ?
        `).run(id, scheduledCity(profile, day, cityAvailable));
        return account(accountById.get(id));
      });
    },
    saveSuggestedSchool(id, school, previous) {
      return db.prepare(`
        UPDATE accounts SET profile = json_set(profile, '$.school', ?)
        WHERE id = ? AND COALESCE(json_extract(profile, '$.school'), '') = ?
      `).run(school, id, previous).changes === 1;
    },
    saveSettings(value) {
      db.prepare("UPDATE site_settings SET settings = ? WHERE id = 1").run(JSON.stringify(value));
    },
    answerPrompt(token, accepted, day, now) {
      transaction(() => {
        const context = getSession(token, now);
        const pending = context && prompt(context, day, now);
        if (!pending) throw new HttpError(409, "这条地点提示已处理或已过期。");
        if (accepted) {
          db.prepare("UPDATE accounts SET override_city = ?, override_until = ? WHERE id = ?")
            .run(pending.observed, now + settings().overrideDays * DAY_MS, context.account.id);
        }
        db.prepare(`
          UPDATE sessions SET observed_city = NULL, expected_city = NULL, prompt_until = NULL
          WHERE token_hash = ?
        `).run(context.session.token_hash);
      });
    },
    endOverride(id) {
      db.prepare("UPDATE accounts SET override_city = NULL, override_until = NULL WHERE id = ?").run(id);
    },
    seedDemo(subject, profile, city) {
      insertAccount.run(randomUUID(), "demo", subject, null, JSON.stringify(profile), city);
    },
  };
}
