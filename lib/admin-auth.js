import { createHmac, timingSafeEqual } from "node:crypto";

export const adminCookieName = "odboj_admin_session";
export const adminSessionDuration = 8 * 60 * 60;

export function adminAuthConfigured() {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_SESSION_SECRET?.length >= 32);
}

function sessionSecret() {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("ADMIN_SESSION_SECRET musí mít alespoň 32 znaků.");
  }
  return secret;
}

function sign(expiration) {
  return createHmac("sha256", sessionSecret()).update(expiration).digest("hex");
}

export function checkAdminPassword(password) {
  const expected = process.env.ADMIN_PASSWORD;
  if (typeof password !== "string" || !expected) return false;
  const providedBuffer = Buffer.from(password);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length
    && timingSafeEqual(providedBuffer, expectedBuffer);
}

export function createAdminSession() {
  const expiration = String(Math.floor(Date.now() / 1000) + adminSessionDuration);
  return `${expiration}.${sign(expiration)}`;
}

export function isAdminSessionValid(request) {
  const cookieHeader = request.headers.cookie ?? "";
  const cookie = cookieHeader.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${adminCookieName}=`));
  if (!cookie) return false;

  const value = cookie.slice(adminCookieName.length + 1);
  const [expiration, signature, extra] = value.split(".");
  if (!expiration || !signature || extra || !/^\d+$/.test(expiration)) return false;
  if (!/^[\da-f]{64}$/i.test(signature)) return false;
  if (Number(expiration) <= Math.floor(Date.now() / 1000)) return false;

  const expected = Buffer.from(sign(expiration), "hex");
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function sessionCookie(value, maxAge = adminSessionDuration) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${adminCookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

export function sendJson(response, status, body) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(body));
}
