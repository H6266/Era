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

  it("creates refund policy values through the same-origin CSRF-protected mutation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        policy: {
          id: "policy-1",
          merchantId: "merchant-1",
          maxRefundPercentage: 75,
          maxRefundAmount: 5000,
          allowPartialRefunds: true,
          refundWindowDays: 45,
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-01T00:00:00.000Z"
        }
      }), { status: 201, headers: { "Content-Type": "application/json" } })
    );
    vi.stubGlobal("fetch", fetchMock);

    await portalApi.createRefundPolicy({
      maxRefundPercentage: 75,
      maxRefundAmount: 5000,
      allowPartialRefunds: true,
      refundWindowDays: 45
    }, "csrf-policy-token");

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(options.method).toBe("POST");
    expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-policy-token");
    expect(JSON.parse(String(options.body))).toEqual({
      maxRefundPercentage: 75,
      maxRefundAmount: 5000,
      allowPartialRefunds: true,
      refundWindowDays: 45
    });
  });

  it("submits a merchant reconciliation check with session CSRF protection", async () => {
    const record = {
      id: "reconciliation-1",
      transactionId: "txn-1",
      expectedStatus: "captured",
      actualStatus: "captured",
      expectedAmount: 12500,
      actualAmount: 12500,
      expectedProviderRef: "provider-1",
      actualProviderRef: "provider-1",
      status: "matched",
      createdAt: "2025-01-01T00:00:00.000Z"
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ record }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(portalApi.reconcileTransaction("txn-1", {
      expectedStatus: "captured",
      expectedAmount: 12500,
      expectedProviderRef: "provider-1"
    }, "csrf-reconciliation-token")).resolves.toEqual(record);

    const [path, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/reconciliation/txn-1");
    expect(options.method).toBe("POST");
    expect(options.credentials).toBe("include");
    expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-reconciliation-token");
    expect(JSON.parse(String(options.body))).toEqual({
      expectedStatus: "captured",
      expectedAmount: 12500,
      expectedProviderRef: "provider-1"
    });
  });
});
