import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  generateLink: vi.fn(),
  verifyOtp: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ value: mocks.cookies.get(name) }),
    set: (name: string, value: string) => mocks.cookies.set(name, value),
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { verifyOtp: mocks.verifyOtp } }),
}));
vi.mock("@/lib/api-auth", () => ({
  buildSupabaseAdminClient: () => ({ auth: { admin: { generateLink: mocks.generateLink } } }),
}));
vi.mock("@/lib/rate-limit", () => ({
  getRateLimitKey: () => "test-ip",
  rateLimit: mocks.rateLimit,
}));

import { confirmPasswordRecovery } from "./actions";
import { sendPasswordRecoveryEmail } from "@/lib/password-recovery-email";
import { startPasswordRecoveryRequest } from "@/lib/password-recovery-server";

const email = "cuenta@example.test";
const config = { apiKey: "test-key", domain: "condusoft.co" };
const request = new Request("https://condusoft.co");

describe("password recovery over the production mail provider", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.cookies.clear();
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://condusoft.co");
    mocks.rateLimit.mockResolvedValue({ ok: true });
    mocks.generateLink.mockResolvedValue({
      data: { properties: { hashed_token: "test-recovery-token" } },
      error: null,
    });
    mocks.verifyOtp.mockResolvedValue({ data: { session: {} }, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends a ConduSoft link and verifies it only in the requesting browser", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "email-id" }));
    vi.stubGlobal("fetch", fetch);

    const secret = await startPasswordRecoveryRequest();
    await sendPasswordRecoveryEmail(email, request, secret, config);

    expect(mocks.generateLink).toHaveBeenCalledExactlyOnceWith({ type: "recovery", email });
    expect(fetch).toHaveBeenCalledOnce();
    const payload = JSON.parse(fetch.mock.calls[0][1].body);
    expect(payload.to).toEqual([email]);
    const url = new URL(payload.text.match(/https:\/\/\S+/)[0]);
    expect(url.origin + url.pathname).toBe("https://condusoft.co/recuperar-contrasena/enlace");
    expect(url.search).toBe("");
    const form = new FormData();
    new URLSearchParams(url.hash.slice(1)).forEach((value, key) => form.set(key, value));

    await expect(confirmPasswordRecovery(form)).resolves.toEqual({ confirmed: true });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({
      token_hash: "test-recovery-token",
      type: "recovery",
    });

    mocks.cookies.clear();
    await expect(confirmPasswordRecovery(form)).resolves.toEqual({ confirmed: false });
    expect(mocks.verifyOtp).toHaveBeenCalledTimes(1);
  });

  it("honors the request limit before generating or sending a recovery link", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mocks.rateLimit.mockResolvedValueOnce({ ok: false });

    await sendPasswordRecoveryEmail(email, request, "test-secret", config);

    expect(mocks.generateLink).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
