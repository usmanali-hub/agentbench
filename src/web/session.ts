import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Session ownership for the local/demo web app.
 * Server issues an opaque session id in an HttpOnly signed cookie
 * (HMAC-SHA256, SESSION_SECRET env or per-process random secret).
 * Client-supplied sessionId values are never trusted: routes derive
 * the cart session only from a valid signed cookie, so changing an
 * identifier cannot reach another user's cart. This is demo-grade
 * ownership, not production authentication; see README deployment notes.
 */
const SECRET = process.env.SESSION_SECRET ?? randomUUID();
export const SESSION_COOKIE = "shopperos_session";

const sign = (id: string) =>
  createHmac("sha256", SECRET).update(id).digest("base64url");

export function issueSessionCookie(): { sessionId: string; cookie: string } {
  const sessionId = randomUUID();
  return { sessionId, cookie: cookieHeader(sessionId) };
}
export function cookieHeader(sessionId: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${sessionId}.${sign(sessionId)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400${secure}`;
}

/** Valid signed session id from cookie header, else null. */
export function sessionFromCookie(cookieHeaderValue: string | null): string | null {
  if (!cookieHeaderValue) return null;
  for (const part of cookieHeaderValue.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k !== SESSION_COOKIE) continue;
    const value = v.join("=");
    const dot = value.lastIndexOf(".");
    if (dot <= 0) return null;
    const id = value.slice(0, dot), sig = value.slice(dot + 1);
    const expected = sign(id);
    if (sig.length !== expected.length) return null;
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
  }
  return null;
}

/** Existing valid session, or issue a new one (cookie to set). */
export function resolveSession(req: Request): { sessionId: string; setCookie?: string } {
  const existing = sessionFromCookie(req.headers.get("cookie"));
  if (existing) return { sessionId: existing };
  const issued = issueSessionCookie();
  return { sessionId: issued.sessionId, setCookie: issued.cookie };
}

/**
 * In-memory rate limit + model usage cap per session (demo guardrail
 * against API budget abuse). Defaults: 30 requests/min, 60 model
 * requests/day per session; env-tunable. Not distributed; a public
 * deployment needs a shared limiter + auth (documented).
 */
const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();
const modelHits = new Map<string, { day: string; count: number }>();

export function checkRateLimit(sessionId: string, now = Date.now()): boolean {
  const limit = Number(process.env.SHOPPER_RATE_LIMIT_PER_MIN ?? 30);
  const arr = (hits.get(sessionId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= limit) { hits.set(sessionId, arr); return false; }
  arr.push(now); hits.set(sessionId, arr);
  return true;
}
export function checkModelBudget(sessionId: string, now = new Date()): boolean {
  const limit = Number(process.env.SHOPPER_MODEL_REQUESTS_PER_DAY ?? 60);
  const day = now.toISOString().slice(0, 10);
  const rec = modelHits.get(sessionId);
  if (!rec || rec.day !== day) { modelHits.set(sessionId, { day, count: 1 }); return true; }
  if (rec.count >= limit) return false;
  rec.count++;
  return true;
}
export function resetRateLimitsForTests(): void { hits.clear(); modelHits.clear(); }
