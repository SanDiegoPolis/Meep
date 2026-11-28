import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { promisify } from "node:util";
import { HttpError } from "./profile.js";

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const dummyHash = "00".repeat(64);

export function loginIdentifier(value) {
  if (typeof value !== "string" || value.length > 254) return null;
  const input = value.trim();
  if (/^[^\s@]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(input)) return input.toLowerCase();
  const phone = input.replace(/[ ()-]/g, "");
  if (/^1[3-9]\d{9}$/.test(phone)) return "+86" + phone;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

function normalizedUsername(value) {
  if (typeof value !== "string") return null;
  const username = value.trim().normalize("NFC");
  return /^[\p{Unified_Ideograph}〇A-Za-z0-9_]{2,16}$/u.test(username) ? username : null;
}

export function usernameIdentifier(value) {
  return normalizedUsername(value)?.toLowerCase() ?? null;
}

export async function hashPassword(password) {
  const salt = randomBytes(32);
  const hash = await derive(password, salt, 32, options);
  return salt.toString("hex") + hash.toString("hex");
}

export function passwordAuthentication(store) {
  const attempts = new Map();
  let sweepAt = 0;
  let availableAt = 0;
  let remaining = 0;
  let registrations = 0;
  let running = 0;

  function claim(now, message, registering = false) {
    if (now >= availableAt) {
      remaining = 120;
      registrations = 20;
      availableAt = now + 60_000;
    }
    if (remaining <= 0 || running >= 3 || (registering && registrations <= 0)) {
      throw new HttpError(429, message);
    }
    remaining--;
    if (registering) registrations--;
  }

  async function hashWithinBudget(operation) {
    running++;
    try {
      return await operation();
    } finally {
      running--;
    }
  }

  async function register({ username, password }, now, address) {
    const nickname = normalizedUsername(username);
    if (!nickname) throw new HttpError(400, "用户名须为 2–16 个字符，可使用汉字、英文字母、数字和下划线。");
    if (typeof password !== "string" || Buffer.byteLength(password) > 256 || Array.from(password).length < 8) {
      throw new HttpError(400, "密码须至少 8 个字符，且不超过 256 字节。");
    }
    const message = "注册请求过多，请稍后再试。";
    claim(now, message, true);
    if (store.claimPasswordAttempt && !await store.claimPasswordAttempt("register:" + (address ?? ""), now, 20, 60_000)) {
      throw new HttpError(429, message);
    }
    return { username: nickname.toLowerCase(), nickname, hash: await hashWithinBudget(() => hashPassword(password)) };
  }

  async function verify({ username, identifier, password }, now) {
    const byUsername = username !== undefined;
    const login = byUsername ? usernameIdentifier(username) : loginIdentifier(identifier);
    if (!login || typeof password !== "string" || !password || Buffer.byteLength(password) > 256) {
      throw new HttpError(400, byUsername ? "请填写有效的用户名和密码。" : "请填写有效的邮箱或手机号和密码。");
    }

    const credential = await store.passwordCredential(login);
    const key = credential?.subject ?? login;
    if (now >= sweepAt) {
      for (const [id, attempt] of attempts) {
        if (attempt.until <= now) attempts.delete(id);
      }
      sweepAt = now + 60_000;
    }
    const prior = attempts.get(key);
    const attempt = prior?.until > now ? prior : { count: 0, until: now + 15 * 60_000 };
    const limitMessage = "登录尝试过多，请稍后再试。";
    if (attempt.count >= 8) throw new HttpError(429, limitMessage);
    claim(now, limitMessage);
    if (store.claimPasswordAttempt && !await store.claimPasswordAttempt("login:" + key, now, 8, 15 * 60_000)) {
      throw new HttpError(429, limitMessage);
    }
    attempt.count++;
    attempts.set(key, attempt);

    const stored = Buffer.from(credential?.hash ?? dummyHash, "hex");
    const derived = await hashWithinBudget(() => derive(password, stored.subarray(0, 32), 32, options));
    if (!timingSafeEqual(derived, stored.subarray(32)) || !credential) {
      throw new HttpError(401, byUsername ? "用户名或密码不正确。" : "邮箱、手机号或密码不正确。");
    }
    attempts.delete(key);
    if (store.clearPasswordAttempts) await store.clearPasswordAttempts("login:" + key);
    return { provider: "password", subject: credential.subject, passwordHash: credential.hash };
  }

  return { register, verify };
}
