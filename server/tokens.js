import { createHash, randomBytes } from "node:crypto";

export const nonce = () => randomBytes(32).toString("base64url");
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export const validNonce = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
