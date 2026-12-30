import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adminCookieName,
  checkAdminPassword,
  createAdminSession,
  isAdminSessionValid,
} from "../lib/admin-auth.js";

afterEach(() => vi.unstubAllEnvs());

describe("serverové ověření učitelské relace", () => {
  it("porovnává heslo a odmítá odlišnou hodnotu", () => {
    vi.stubEnv("ADMIN_PASSWORD", "test-passphrase");
    expect(checkAdminPassword("test-passphrase")).toBe(true);
    expect(checkAdminPassword("wrong-passphrase")).toBe(false);
  });

  it("ověří podepsanou cookie a odmítne pozměněný podpis", () => {
    vi.stubEnv("ADMIN_SESSION_SECRET", "s".repeat(48));
    const token = createAdminSession();
    const request = { headers: { cookie: `${adminCookieName}=${token}` } };
    expect(isAdminSessionValid(request)).toBe(true);
    request.headers.cookie = `${adminCookieName}=${token}x`;
    expect(isAdminSessionValid(request)).toBe(false);
  });
});
