import { afterEach, describe, expect, it, vi } from "vitest";
import handler from "../api/admin-create-room.js";
import { adminCookieName, createAdminSession } from "../lib/admin-auth.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("API založení místnosti", () => {
  it("přijme aktuální časy hry bez časovaného epilogu a uzavření", async () => {
    vi.stubEnv("ADMIN_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "room-id", code: "ABC123" })));
    vi.stubGlobal("fetch", fetchMock);
    const body = {
      code: "ABC123",
      secret: "r".repeat(48),
      testMode: false,
      phaseDurations: {
        intro: 180,
        round1: { reading: 60, discussion: 120, voting: 60, result: 60 },
        round: { reading: 60, discussion: 150, voting: 60, result: 90 },
      },
    };
    const response = {
      statusCode: 0,
      headers: {},
      body: "",
      setHeader(name, value) { this.headers[name] = value; },
      end(value) { this.body = value; },
    };

    await handler({
      method: "POST",
      headers: { cookie: `${adminCookieName}=${createAdminSession()}` },
      body,
    }, response);

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ id: "room-id", code: "ABC123" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
