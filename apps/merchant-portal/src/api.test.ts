import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, portalApi } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("portalApi", () => {
  it("uses the same-origin session cookie without sending API keys", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ configured: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await portalApi.getAuthStatus();

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(options.credentials).toBe("include");
    expect(new Headers(options.headers).has("x-api-key")).toBe(false);
  });

  it("requires a CSRF token for session mutations and disables transport retries", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await portalApi.logout("csrf-token");

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(options.method).toBe("POST");
    expect(options.credentials).toBe("include");
    expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-token");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("surfaces API status and error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({
          error: "unauthorized",
          message: "Your session has expired. Sign in again."
        }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    await expect(portalApi.getSession()).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      code: "unauthorized",
      message: "Your session has expired. Sign in again."
    } satisfies Partial<ApiError>);
  });
});
