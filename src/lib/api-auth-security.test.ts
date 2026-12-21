// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAllowedOrigin, authorizeApiRequest } from "./api-auth";

const mockAuth = vi.hoisted(() => ({
  getUser: vi.fn(),
  getClaims: vi.fn(),
  from: vi.fn(),
}));

// Las lecturas verifican el JWT localmente; por defecto los claims reflejan al usuario simulado.
async function claimsFromMockedUser() {
  const result = await mockAuth.getUser();
  const user = result?.data?.user;
  return {
    data: user ? { claims: { sub: user.id, app_metadata: user.app_metadata } } : null,
    error: result?.error ?? null,
  };
}

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: mockAuth.getUser,
      getClaims: mockAuth.getClaims,
    },
    from: mockAuth.from,
  }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: () => [],
  }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

describe("api-auth security controls", () => {
  describe("isAllowedOrigin", () => {
    it("allows requests when origin header is absent (same-origin, curl, mobile native)", () => {
      expect(isAllowedOrigin(null, "example.com")).toBe(true);
      expect(isAllowedOrigin("", "example.com")).toBe(true);
    });

    it("allows matching origins with same host and port", () => {
      expect(isAllowedOrigin("http://localhost:3000", "localhost:3000")).toBe(true);
      expect(isAllowedOrigin("https://condusoft.co", "condusoft.co")).toBe(true);
      expect(isAllowedOrigin("https://app.escuela.com", "app.escuela.com:443")).toBe(true);
    });

    it("handles multiple forwarded hosts", () => {
      expect(isAllowedOrigin("https://condusoft.co", "condusoft.co, proxy.internal")).toBe(true);
    });

    it("rejects untrusted third-party origins (anti-CSRF)", () => {
      expect(isAllowedOrigin("https://malicious-attacker.com", "condusoft.co")).toBe(false);
      expect(isAllowedOrigin("http://evil.local", "localhost:3000")).toBe(false);
    });
  });

  describe("authorizeApiRequest security checks", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mockAuth.getClaims.mockImplementation(claimsFromMockedUser);
    });

    it("rejects cross-site requests via Sec-Fetch-Site", async () => {
      const request = new Request("https://condusoft.co/api/sedes", {
        method: "POST",
        headers: {
          "sec-fetch-site": "cross-site",
          origin: "https://evil.com",
        },
      });

      const result = await authorizeApiRequest(["super_admin"], request);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
      }
    });

    it("rejects mutative requests with foreign Origin header", async () => {
      const request = new Request("https://condusoft.co/api/sedes", {
        method: "POST",
        headers: {
          host: "condusoft.co",
          origin: "https://evil-attacker.com",
        },
      });

      const result = await authorizeApiRequest(["super_admin"], request);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
      }
    });

    it("enforces debe_cambiar_password on server API requests", async () => {
      mockAuth.getUser.mockResolvedValue({
        data: {
          user: {
            id: "user-with-temp-pass",
            user_metadata: { debe_cambiar_password: false },
            app_metadata: { debe_cambiar_password: true },
          },
        },
        error: null,
      });

      const request = new Request("https://condusoft.co/api/alumnos", {
        method: "GET",
      });

      const result = await authorizeApiRequest(["alumno"], request);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
        const data = await result.response.json();
        expect(data.code).toBe("MUST_CHANGE_PASSWORD");
      }
    });

    it("permits requests when allowMustChangePassword is explicitly set", async () => {
      mockAuth.getUser.mockResolvedValue({
        data: {
          user: {
            id: "user-with-temp-pass",
            user_metadata: { debe_cambiar_password: false },
            app_metadata: { debe_cambiar_password: true },
          },
        },
        error: null,
      });

      mockAuth.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({
              data: {
                id: "user-with-temp-pass",
                rol: "alumno",
                escuela_id: "escuela-1",
                sede_id: "sede-1",
                activo: true,
              },
              error: null,
            }),
          }),
        }),
      });

      const request = new Request("https://condusoft.co/api/alumnos", {
        method: "GET",
      });

      const result = await authorizeApiRequest(["alumno"], {
        request,
        allowMustChangePassword: true,
      });
      expect(result.ok).toBe(true);
    });

    it("verifica lecturas con el JWT local y escrituras contra Supabase Auth", async () => {
      const perfil = {
        id: "u1",
        rol: "admin_escuela",
        escuela_id: "e1",
        sede_id: null,
        activo: true,
      };
      mockAuth.getUser.mockResolvedValue({
        data: { user: { id: "u1", app_metadata: {} } },
        error: null,
      });
      mockAuth.from.mockReturnValue({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: perfil, error: null }) }),
        }),
      });

      const read = await authorizeApiRequest(
        ["admin_escuela"],
        new Request("https://condusoft.co/api/alumnos", { method: "GET" })
      );
      expect(read.ok).toBe(true);
      expect(mockAuth.getClaims).toHaveBeenCalledTimes(1);
      expect(mockAuth.getUser).toHaveBeenCalledTimes(1); // solo desde el simulador de claims

      mockAuth.getClaims.mockClear();
      mockAuth.getUser.mockClear();
      const write = await authorizeApiRequest(
        ["admin_escuela"],
        new Request("https://condusoft.co/api/alumnos", {
          method: "POST",
          headers: { host: "condusoft.co", origin: "https://condusoft.co" },
        })
      );
      expect(write.ok).toBe(true);
      expect(mockAuth.getClaims).not.toHaveBeenCalled();
      expect(mockAuth.getUser).toHaveBeenCalledTimes(1);
    });

    it("rechaza lecturas con un JWT inválido y perfiles inactivos", async () => {
      mockAuth.getClaims.mockResolvedValue({ data: null, error: new Error("invalid JWT") });
      const invalid = await authorizeApiRequest(
        ["admin_escuela"],
        new Request("https://condusoft.co/api/alumnos", { method: "GET" })
      );
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) expect(invalid.response.status).toBe(401);

      mockAuth.getClaims.mockResolvedValue({
        data: { claims: { sub: "u2", app_metadata: {} } },
        error: null,
      });
      mockAuth.from.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: "u2",
                rol: "admin_escuela",
                escuela_id: "e1",
                sede_id: null,
                activo: false,
              },
              error: null,
            }),
          }),
        }),
      });
      const inactive = await authorizeApiRequest(
        ["admin_escuela"],
        new Request("https://condusoft.co/api/alumnos", { method: "GET" })
      );
      expect(inactive.ok).toBe(false);
      if (!inactive.ok) expect(inactive.response.status).toBe(403);
    });
  });
});
