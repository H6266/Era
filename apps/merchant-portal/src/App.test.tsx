import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("era.signup-demo.requests.v1");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("merchant portal overview", () => {
  it("does not invent financial values when summary data cannot be loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(
          JSON.stringify({
            user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
            memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
            selectedMerchantId: "merchant-1",
            scopes: ["payments:read", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write", "api_keys:read", "api_keys:write"],
            csrfToken: "csrf-token",
            environment: "unknown"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({
        error: "service_unavailable",
        message: path === "/merchant/summary"
          ? "Financial summary unavailable for this test."
          : "Recent transactions unavailable for this test."
      }), { status: 503, headers: { "Content-Type": "application/json" } });
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText("Financial summary unavailable for this test.")).toBeInTheDocument();
    expect(screen.getByText("ENVIRONMENT NOT SET")).toBeInTheDocument();
    expect(screen.queryByText("$12,450.00")).not.toBeInTheDocument();
  });

  it("shows all merchant summary counts returned by the API", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
          selectedMerchantId: "merchant-1",
          scopes: ["payments:read"],
          csrfToken: "csrf-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/merchant/summary") {
        return new Response(JSON.stringify({ currencies: [{
          currency: "USD",
          transactionCount: 10,
          pendingCount: 2,
          pendingAmountMinor: "2500",
          failedCount: 1,
          capturedCount: 4,
          settledCount: 3,
          refundedCount: 1,
          capturedGrossMinor: "12500",
          refundedMinor: "500",
          netCapturedMinor: "12000"
        }] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/payments?limit=5&page=1") {
        return new Response(JSON.stringify({ transactions: [], pagination: {
          page: 1, limit: 5, total: 0, totalPages: 0
        } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const summary = await screen.findByText("Pending / authorized");
    const summaryCard = summary.closest("section");
    expect(summaryCard).not.toBeNull();
    expect(within(summaryCard!).getByText("Transactions")).toBeInTheDocument();
    expect(within(summaryCard!).getByText("Captured")).toBeInTheDocument();
    expect(within(summaryCard!).getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("12,500 USD")).toBeInTheDocument();
    expect(screen.getByText("2,500 USD")).toBeInTheDocument();
  });

  it("creates an API key through the session API and clears its one-time secret when closed", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
          selectedMerchantId: "merchant-1",
          scopes: ["payments:read", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write", "api_keys:read", "api_keys:write"],
          csrfToken: "csrf-test-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/api-keys/audit") {
        return new Response(JSON.stringify({ events: [] }), { status: 200 });
      }
      if (path === "/api-keys" && init?.method === "POST") {
        return new Response(JSON.stringify({
          apiKey: {
            id: "key-1",
            key: "era_test_one-time-secret",
            prefix: "era_test_",
            name: "Checkout service",
            scopes: ["payments:read"],
            expiresAt: null
          }
        }), { status: 201, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/api-keys") {
        return new Response(JSON.stringify({ apiKeys: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/api-keys"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole("button", { name: "Create API key" }));
    fireEvent.change(screen.getByLabelText("Key name"), { target: { value: "Checkout service" } });
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));
    expect(await screen.findByDisplayValue("era_test_one-time-secret")).toBeInTheDocument();

    const createCall = fetchMock.mock.calls.find(([input, init]) =>
      String(input) === "/api-keys" && init?.method === "POST"
    );
    expect(createCall).toBeDefined();
    const createOptions = createCall?.[1] as RequestInit;
    expect(new Headers(createOptions.headers).get("X-CSRF-Token")).toBe("csrf-test-token");
    expect(JSON.parse(String(createOptions.body))).toMatchObject({
      name: "Checkout service",
      scopes: ["payments:read"]
    });

    fireEvent.click(screen.getByRole("button", { name: "Close and clear secret" }));
    await waitFor(() => {
      expect(screen.queryByDisplayValue("era_test_one-time-secret")).not.toBeInTheDocument();
    });
    expect(window.localStorage.length).toBe(0);
  });

  it("creates a webhook endpoint with an explicit HTTPS URL, selected event, and CSRF token", async () => {
    const endpoint = {
      id: "webhook-1",
      merchantId: "merchant-1",
      url: "https://merchant.example/events",
      events: ["payment.captured"],
      active: true,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z"
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
          selectedMerchantId: "merchant-1",
          scopes: ["payments:read", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write", "api_keys:read", "api_keys:write"],
          csrfToken: "csrf-test-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/webhooks" && init?.method === "POST") {
        return new Response(JSON.stringify({ endpoint }), { status: 201, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/webhooks") {
        return new Response(JSON.stringify({ endpoints: [endpoint] }), { status: 200 });
      }
      if (path === "/webhooks/webhook-1/deliveries?limit=50") {
        return new Response(JSON.stringify({ deliveries: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/webhooks"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add endpoint" }));
    fireEvent.change(screen.getByLabelText("HTTPS endpoint URL"), {
      target: { value: "https://merchant.example/events" }
    });
    fireEvent.change(screen.getByLabelText("Signing secret"), {
      target: { value: "test-signing-secret-with-adequate-length" }
    });
    fireEvent.click(screen.getByLabelText(/payment\.captured/));
    fireEvent.click(screen.getByRole("button", { name: "Create endpoint" }));

    await screen.findByText("https://merchant.example/events");
    const createCall = fetchMock.mock.calls.find(([input, init]) =>
      String(input) === "/webhooks" && init?.method === "POST"
    );
    expect(createCall).toBeDefined();
    const createOptions = createCall?.[1] as RequestInit;
    expect(new Headers(createOptions.headers).get("X-CSRF-Token")).toBe("csrf-test-token");
    expect(JSON.parse(String(createOptions.body))).toEqual({
      url: "https://merchant.example/events",
      secret: "test-signing-secret-with-adequate-length",
      events: ["payment.captured"]
    });
  });

  it("does not fetch refunds when the session lacks refund-read permission", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
        memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "developer" }],
        selectedMerchantId: "merchant-1",
        scopes: ["payments:read"],
        csrfToken: "csrf-test-token",
        environment: "sandbox"
      }), { status: 200, headers: { "Content-Type": "application/json" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/refunds"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText("Your merchant role does not grant this view")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/auth/session");
  });

  it("creates a refund policy from settings instead of inventing defaults", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
          selectedMerchantId: "merchant-1",
          scopes: ["policies:read", "policies:write"],
          csrfToken: "csrf-policy-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/refund-policies" && init?.method === "POST") {
        return new Response(JSON.stringify({
          policy: {
            id: "policy-1",
            merchantId: "merchant-1",
            maxRefundPercentage: 80,
            maxRefundAmount: 5000,
            allowPartialRefunds: true,
            refundWindowDays: 45,
            createdAt: "2025-01-01T00:00:00.000Z",
            updatedAt: "2025-01-01T00:00:00.000Z"
          }
        }), { status: 201, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/refund-policies") {
        return new Response(JSON.stringify({ error: "not_found", message: "No refund policy configured" }), {
          status: 404,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/settings"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText("No refund policy is configured")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Maximum refund percentage"), { target: { value: "80" } });
    fireEvent.change(screen.getByLabelText("Absolute maximum · minor units"), { target: { value: "5000" } });
    fireEvent.change(screen.getByLabelText("Refund window · days"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Create policy" }));

    expect(await screen.findByText("Refund policy saved.")).toBeInTheDocument();
    const createCall = fetchMock.mock.calls.find(([input, init]) =>
      String(input) === "/refund-policies" && init?.method === "POST"
    );
    expect(createCall).toBeDefined();
    expect(new Headers(createCall?.[1]?.headers).get("X-CSRF-Token")).toBe("csrf-policy-token");
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      maxRefundPercentage: 80,
      maxRefundAmount: 5000,
      allowPartialRefunds: true,
      refundWindowDays: 45
    });
  });

  it("loads settlement batches and explicitly distinguishes batch status from payout confirmation", async () => {
    const settlement = {
      id: "settlement-1",
      merchantId: "merchant-1",
      currency: "USD",
      totalAmount: 12500,
      totalAmountMinor: "12500",
      transactionCount: 3,
      status: "settled",
      settlementType: "t1",
      scheduleAt: "2025-01-03T00:00:00.000Z",
      createdAt: "2025-01-02T00:00:00.000Z"
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "finance" }],
          selectedMerchantId: "merchant-1",
          scopes: ["payments:read", "settlements:read"],
          csrfToken: "csrf-test-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/settlements?limit=50") {
        return new Response(JSON.stringify({ settlements: [settlement] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (path === "/settlements/settlement-1") {
        return new Response(JSON.stringify({ settlement }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/settlements"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole("link", { name: "settlement-1" }));
    expect(await screen.findByText("Recorded batch amount")).toBeInTheDocument();
    expect(screen.getByText("Batch status is not payout confirmation")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/settlements/settlement-1", expect.any(Object));
  });

  it("does not retry or permit another refund after an unresolved provider outcome", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "finance" }],
          selectedMerchantId: "merchant-1",
          scopes: ["payments:read", "refunds:read", "refunds:write"],
          csrfToken: "csrf-test-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/payments/txn-refund") {
        return new Response(JSON.stringify({
          id: "txn-refund",
          merchantId: "merchant-1",
          status: "captured",
          amount: 1000,
          amountMinor: "1000",
          currency: "USD",
          paymentMethod: "card",
          provider: "sandbox",
          providerReference: "provider-ref",
          customerId: null,
          description: "Test payment",
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-01T00:00:00.000Z",
          authorizedAt: null,
          capturedAt: "2025-01-01T00:00:00.000Z",
          settledAt: null,
          failureReason: null,
          refundedAmountMinor: "0",
          reservedRefundAmountMinor: "0",
          refundableAmountMinor: "1000"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/payments/txn-refund/refund" && init?.method === "POST") {
        return new Response(JSON.stringify({
          error: "refund_outcome_unknown",
          message: "Verify provider outcome before retrying."
        }), { status: 503, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/transactions/txn-refund"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByText("Refund capacity");
    fireEvent.change(screen.getByLabelText("Refund amount (minor units)"), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit refund" }));

    expect(await screen.findByText("The refund outcome is unresolved. Do not retry; verify the provider status before taking further action.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verification required" })).toBeDisabled();
    const refundCalls = fetchMock.mock.calls.filter(([input, init]) =>
      String(input) === "/payments/txn-refund/refund" && init?.method === "POST"
    );
    expect(refundCalls).toHaveLength(1);
    expect(new Headers(refundCalls[0][1]?.headers).get("Idempotency-Key")).toBeTruthy();
    expect(new Headers(refundCalls[0][1]?.headers).get("X-CSRF-Token")).toBe("csrf-test-token");
  });

  it("reconciles an owned transaction through the merchant-scoped engine route", async () => {
    const record = {
      id: "reconciliation-1",
      transactionId: "txn-reconciliation",
      expectedStatus: "captured",
      actualStatus: "captured",
      expectedAmount: 12500,
      actualAmount: 12500,
      expectedProviderRef: "provider-1",
      actualProviderRef: "provider-1",
      status: "matched",
      createdAt: "2025-01-01T00:00:00.000Z"
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
          selectedMerchantId: "merchant-1",
          scopes: ["reconciliation:read", "reconciliation:write"],
          csrfToken: "csrf-reconciliation-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/reconciliation/txn-reconciliation" && init?.method === "POST") {
        return new Response(JSON.stringify({ record }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/reconciliation"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.change(await screen.findByLabelText("ERA transaction reference"), {
      target: { value: "txn-reconciliation" }
    });
    fireEvent.change(screen.getByLabelText("Expected amount · minor units"), {
      target: { value: "12500" }
    });
    fireEvent.change(screen.getByLabelText("Expected provider reference (optional)"), {
      target: { value: "provider-1" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Compare with ERA" }));

    expect(await screen.findByText("Reconciliation result")).toBeInTheDocument();
    expect(screen.getByText("matched", { exact: true })).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { name: "Expected" }).parentElement!).getByText("12,500", { exact: true })).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { name: "ERA record" }).parentElement!).getByText("12,500", { exact: true })).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input, init]) =>
      String(input) === "/reconciliation/txn-reconciliation" && init?.method === "POST"
    );
    expect(call).toBeDefined();
    expect(new Headers(call?.[1]?.headers).get("X-CSRF-Token")).toBe("csrf-reconciliation-token");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      expectedStatus: "captured",
      expectedAmount: 12500,
      expectedProviderRef: "provider-1"
    });
  });

  it("offers Google and Apple login plus an approval-gated access-request mode", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (path === "/auth/oidc/status") {
        return new Response(JSON.stringify({
          configured: true,
          providers: { google: true, apple: true, custom: false }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const googleButton = await screen.findByRole("button", { name: /Continue with Google \(Gmail\)/ });
    await waitFor(() => expect(googleButton).toBeEnabled());
    expect(screen.getByRole("button", { name: /Continue with Apple/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Request access" }));

    expect(screen.getByRole("heading", { name: /Request access to ERA/ })).toBeInTheDocument();
    expect(screen.getByText(/An administrator must approve your merchant access/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Request access with Google \(Gmail\)/ })).toBeEnabled();
  });

  it("hides unconfigured providers and explains why login and access requests are unavailable", async () => {
    let configured = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (path === "/auth/oidc/status") {
        return new Response(JSON.stringify({
          configured,
          sessionConfigured: configured,
          providers: { google: false, apple: false, custom: configured },
          missingConfiguration: {
            session: configured ? [] : ["ERA_SESSION_SECRET", "ERA_PORTAL_ORIGIN"],
            providers: {
              google: ["ERA_GOOGLE_CLIENT_ID", "ERA_GOOGLE_CLIENT_SECRET", "ERA_GOOGLE_REDIRECT_URI"],
              apple: ["ERA_APPLE_CLIENT_ID", "ERA_APPLE_CLIENT_SECRET", "ERA_APPLE_REDIRECT_URI"],
              custom: configured ? [] : [
                "ERA_OIDC_ISSUER",
                "ERA_OIDC_CLIENT_ID",
                "ERA_OIDC_CLIENT_SECRET",
                "ERA_OIDC_REDIRECT_URI"
              ]
            }
          },
          invalidConfiguration: []
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText("Secure sign-in is not available yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue with Google/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue with Apple/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue with secure sign-in/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Request access" }));
    expect(screen.getByRole("heading", { name: /Request access to ERA/ })).toBeInTheDocument();
    expect(screen.getByText(/Access requests remain unavailable until then/)).toBeInTheDocument();

    configured = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("button", { name: /Continue to request access/ })).toBeEnabled();
  });

  it("offers the interactive local demo without calling protected APIs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      if (path === "/auth/oidc/status") {
        return new Response(JSON.stringify({
          configured: false,
          sessionConfigured: false,
          providers: { google: false, apple: false, custom: false },
          missingConfiguration: {
            session: ["ERA_SESSION_SECRET", "ERA_PORTAL_ORIGIN"],
            providers: { google: [], apple: [], custom: [] }
          },
          invalidConfiguration: []
        }), { status: 200 });
      }
      throw new Error(`Unexpected API request: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole("link", { name: "Open user demo" }));

    expect(await screen.findByRole("heading", { name: "Demo portal" })).toBeInTheDocument();
    expect(screen.getByText(/INTERACTIVE DEMO · NOT SIGNED IN/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Transactions" }));
    expect(await screen.findByRole("heading", { name: "Transactions" })).toBeInTheDocument();
    expect(screen.getByText("txn_demo_001")).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain("/merchant/summary");
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain("/payments");
  });

  it("shows the accounts page without inventing balances", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "merchant@example.test", displayName: "Morgan Merchant" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "owner" }],
          selectedMerchantId: "merchant-1",
          scopes: ["payments:read"],
          csrfToken: "csrf-token",
          environment: "sandbox"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/merchant/summary") {
        return new Response(JSON.stringify({ currencies: [{
          currency: "GHS", transactionCount: 3, pendingCount: 1, pendingAmountMinor: "2500",
          failedCount: 0, capturedCount: 2, settledCount: 1, refundedCount: 0,
          capturedGrossMinor: "12500", refundedMinor: "0", netCapturedMinor: "12500"
        }] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/accounts"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Business accounts" })).toBeInTheDocument();
    expect(screen.getByText("Account balances are unavailable")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "GHS" })).toBeInTheDocument();
    expect(screen.queryByText("Available balance")).not.toBeInTheDocument();
  });

  it("renders the independent checkout demo without a merchant session", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/checkout/demo"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Merchant checkout preview" })).toBeInTheDocument();
    expect(screen.getByText("DEMO")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an unidentified live checkout without exposing payment data", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/checkout/session-missing"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Checkout unavailable" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Checkout session not available" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves the user demo without making an API request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/demo/api-keys"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "API keys" })).toBeInTheDocument();
    expect(screen.getByText("sk_demo_••••")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves the admin demo and simulates access approval without an API request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin-demo"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Access requests" }));
    expect(await screen.findByRole("heading", { name: "Access requests" })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Approve" })[0]);
    expect(screen.getByText("approved")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shares demo signup progress between the user and admin demos without calling the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/demo/signup"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Casey Example" } });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "casey@example.test" } });
    fireEvent.change(screen.getByLabelText("Merchant workspace"), { target: { value: "Northstar Goods" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit demo access request" }));
    expect(await screen.findByText("pending", { selector: "strong" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Open the admin demo to review requests" }));
    fireEvent.click(await screen.findByRole("button", { name: "Access requests" }));
    const requestRow = await screen.findByRole("row", { name: /casey@example\.test/ });
    fireEvent.click(within(requestRow).getByRole("button", { name: "Approve" }));
    expect(within(requestRow).getByText("approved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Memberships" }));
    const membershipRow = await screen.findByRole("row", { name: /casey@example\.test/ });
    expect(within(membershipRow).getByText("viewer")).toBeInTheDocument();
    expect(within(membershipRow).getByText("Created by signup demo")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Open user signup progress" }));
    expect(await screen.findByRole("heading", { name: "Request access" })).toBeInTheDocument();
    expect(await screen.findByText(/admin demo approved this request/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("supports local demo actions and resets without calling the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/demo/transactions"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Transactions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark txn_demo_003 as captured" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add sample transaction" }));
    expect(screen.getByText("txn_demo_004")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Mark txn_demo_004 as captured" }));
    const newTransaction = screen.getByRole("row", { name: /txn_demo_004/ });
    expect(within(newTransaction).getByText("Captured")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Reset demo/ }));
    expect(screen.queryByText("txn_demo_004")).not.toBeInTheDocument();
    expect(screen.getByText("txn_demo_001")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Toggle demo policy Partial refunds" }));
    expect(screen.getByText("Blocked")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the platform admin entry point separate from merchant sessions", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== "/admin/auth/status") {
        throw new Error(`Unexpected request: ${String(input)}`);
      }
      return new Response(JSON.stringify({
        configured: false,
        missingConfiguration: ["ERA_ADMIN_OIDC_CLIENT_ID"],
        invalidConfiguration: [],
        mfaRequired: true
      }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Administrator sign in" })).toBeInTheDocument();
    expect(screen.getByText("Merchant roles do not grant platform administrator access.")).toBeInTheDocument();
    expect(screen.getByText("ERA_ADMIN_OIDC_CLIENT_ID")).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual(["/admin/auth/status"]);
  });

  it("shows platform-wide API key counts and creator attribution only in the staff dashboard", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/admin/auth/status") {
        return new Response(JSON.stringify({
          configured: true,
          missingConfiguration: [],
          invalidConfiguration: [],
          mfaRequired: true
        }), { status: 200 });
      }
      if (path === "/admin/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "staff@example.test", displayName: "Staff Admin" },
          csrfToken: "csrf-test"
        }), { status: 200 });
      }
      if (path === "/admin/api/dashboard") {
        return new Response(JSON.stringify({
          merchants: [{ status: "active", count: 2 }],
          memberships: { active: 3, suspended: 0 },
          accessRequests: [{ status: "pending", count: 0 }],
          transactionSummary: [],
          apiKeys: {
            counts: { active: 7, revoked: 2, expired: 1 },
            byCreator: [{
              merchant_id: "merchant-1",
              merchant_name: "Example Merchant",
              creator_email: "developer@example.test",
              active_count: 2
            }]
          },
          providers: []
        }), { status: 200 });
      }
      throw new Error(`Unexpected API request: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/admin"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "System summary" })).toBeInTheDocument();
    const activeKeysMetric = screen.getByText("Active API keys").closest("article");
    expect(activeKeysMetric).not.toBeNull();
    expect(within(activeKeysMetric!).getByText("7")).toBeInTheDocument();
    expect(screen.getByText("developer@example.test")).toBeInTheDocument();
    expect(screen.getByText("Example Merchant")).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain("/auth/session");
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain("/api-keys");
  });
});
