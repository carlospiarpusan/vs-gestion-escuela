// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { CookieMethodsServer } from "@supabase/ssr";

const { getClaims, getUser, getProfile } = vi.hoisted(() => ({
  getClaims: vi.fn(),
  getUser: vi.fn(),
  getProfile: vi.fn(),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    { cookies }: { cookies: CookieMethodsServer }
  ) => ({
    auth: { getClaims: () => getClaims(cookies), getUser },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: getProfile }) }) }),
  }),
}));
import { proxy } from "./proxy";

function request(path: string, withCookie = true) {
  return new NextRequest(`https://condusoft.co${path}`, {
    headers: withCookie ? { cookie: "sb-test-auth-token=test" } : {},
  });
}

describe("dashboard session proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-id" } }, error: null });
    getUser.mockResolvedValue({ data: { user: { id: "user-id" } }, error: null });
    getProfile.mockResolvedValue({ data: { id: "user-id", activo: true }, error: null });
  });

  it("redirects anonymous dashboard requests without calling auth", async () => {
    const response = await proxy(request("/dashboard", false));
    expect(response.headers.get("location")).toBe("https://condusoft.co/login");
    expect(getClaims).not.toHaveBeenCalled();
  });

  it("verifies the signature before passing dashboard requests to the protected layout", async () => {
    const response = await proxy(request("/dashboard/alumnos"));
    expect(response.headers.get("location")).toBeNull();
    expect(getClaims).toHaveBeenCalledOnce();
    expect(getUser).not.toHaveBeenCalled();
    expect(response.headers.get("server-timing")).toContain("supabase_auth");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it.each([
    { data: null, error: { message: "Invalid JWT" } },
    { data: { claims: {} }, error: null },
    { data: { claims: { sub: "user-id" } }, error: { message: "Expired JWT" } },
  ])("rejects invalid or expired claims", async (result) => {
    getClaims.mockResolvedValue(result);
    const response = await proxy(request("/dashboard"));
    expect(response.headers.get("location")).toBe("https://condusoft.co/login");
  });

  it("checks revocation on login to avoid a redirect loop for signed-out users", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: "Revoked session" } });
    const response = await proxy(request("/login"));
    expect(getUser).toHaveBeenCalledOnce();
    expect(response.headers.get("location")).toBeNull();
  });

  it.each(["/login", "/registro"])(
    "takes an active profile from %s to the dashboard",
    async (path) => {
      const response = await proxy(request(path));
      expect(response.headers.get("location")).toBe("https://condusoft.co/dashboard");
    }
  );

  it.each([
    { data: null, error: null },
    { data: { id: "user-id", activo: false }, error: null },
    { data: null, error: { message: "Profile unavailable" } },
  ])(
    "renders login and registration when the authenticated account cannot open the dashboard",
    async (result) => {
      getProfile.mockResolvedValue(result);
      for (const path of ["/login", "/registro"]) {
        const response = await proxy(request(path));
        expect(response.headers.get("location")).toBeNull();
      }
    }
  );

  it.each(["dashboard-access", "inactive"])(
    "ends redirection on login after %s",
    async (reason) => {
      const response = await proxy(request(`/login?reason=${reason}`));
      expect(response.headers.get("location")).toBeNull();
      expect(getProfile).not.toHaveBeenCalled();
      expect(getUser).not.toHaveBeenCalled();
    }
  );

  it("removes the mobile override once without restarting authentication redirects", async () => {
    const first = await proxy(request("/login?force_mobile=1&reason=dashboard-access"));
    const destination = new URL(first.headers.get("location")!);
    expect(destination.search).toBe("?reason=dashboard-access");
    expect(first.cookies.get("autoescuela_device_variant")?.value).toBe("mobile");
    const last = await proxy(request(destination.pathname + destination.search));
    expect(last.headers.get("location")).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("carries a refreshed session cookie to the dashboard", async () => {
    getClaims.mockImplementation(async (cookies) => {
      cookies.setAll([{ name: "sb-test-auth-token", value: "refreshed", options: { path: "/" } }]);
      return { data: { claims: { sub: "user-id" } }, error: null };
    });
    const response = await proxy(request("/login"));
    expect(response.headers.get("location")).toBe("https://condusoft.co/dashboard");
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("refreshed");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("carries cookie expiration through a redirect to login", async () => {
    getClaims.mockImplementation(async (cookies) => {
      cookies.setAll([
        { name: "sb-test-auth-token", value: "", options: { path: "/", maxAge: 0 } },
      ]);
      return { data: null, error: { message: "Revoked session" } };
    });
    const response = await proxy(request("/dashboard/cartera"));
    expect(response.headers.get("location")).toBe("https://condusoft.co/login");
    expect(response.cookies.get("sb-test-auth-token")).toMatchObject({ value: "", maxAge: 0 });
  });
});
