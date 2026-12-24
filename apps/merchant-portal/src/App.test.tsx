import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("era.signup-demo.requests.v1");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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

  it("shows the configured environment and API readiness instead of a fixed sandbox label", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "developer@example.test", displayName: "Morgan Developer" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "developer" }],
          selectedMerchantId: "merchant-1",
          scopes: ["api_keys:read"],
          csrfToken: "csrf-token",
          environment: "live"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/ready") {
        return new Response(JSON.stringify({
          status: "ready",
          service: "era-api",
          checks: { database: "ok", redis: "ok" }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/developers"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findAllByText("Live")).toHaveLength(2);
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText("Sandbox")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/ready", { credentials: "include" });
  });

  it("shows unconfigured environment and dependency failures from the readiness API", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({
          user: { email: "developer@example.test", displayName: "Morgan Developer" },
          memberships: [{ merchantId: "merchant-1", merchantName: "Example Merchant", role: "developer" }],
          selectedMerchantId: "merchant-1",
          scopes: [],
          csrfToken: "csrf-token",
          environment: "unknown"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/ready") {
        return new Response(JSON.stringify({
          status: "not_ready",
          service: "era-api",
          checks: { database: "ok", redis: "error" }
        }), { status: 503, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/developers"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findAllByText("Not configured")).toHaveLength(2);
    expect(await screen.findByText("Not ready")).toBeInTheDocument();
    expect(screen.getByText("database: ok · redis: error")).toBeInTheDocument();
    expect(screen.queryByText("Sandbox")).not.toBeInTheDocument();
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
    const readPaymentsScope = screen.getByRole("checkbox", { name: /Read payments/ });
    expect(readPaymentsScope).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));
    expect(fetchMock.mock.calls.some(([input, init]) =>
      String(input) === "/api-keys" && init?.method === "POST"
    )).toBe(false);
    fireEvent.click(readPaymentsScope);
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
    expect(screen.getByLabelText("Maximum refund percentage")).toHaveValue(null);
    expect(screen.getByLabelText("Refund window · days")).toHaveValue(null);
    expect(screen.getByLabelText("Partial refund rule")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Maximum refund percentage"), { target: { value: "80" } });
    fireEvent.change(screen.getByLabelText("Absolute maximum · minor units"), { target: { value: "5000" } });
    fireEvent.change(screen.getByLabelText("Refund window · days"), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Partial refund rule"), { target: { value: "true" } });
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
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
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

  it("verifies an owned transaction with its provider through the merchant-scoped route", async () => {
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
      evidenceSource: "sandbox:era_sandbox_card",
      evidenceReference: "provider-1",
      evidenceIngestedAt: "2025-01-01T00:00:00.000Z",
      currency: "GHS",
      actualCurrency: "GHS",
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
      if (path === "/reconciliation/txn-reconciliation/verify-provider" && init?.method === "POST") {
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
    fireEvent.click(screen.getByRole("button", { name: "Verify with provider" }));

    expect(await screen.findByText("Reconciliation result")).toBeInTheDocument();
    expect(screen.getByText("matched", { exact: true })).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { name: "ERA record" }).parentElement!).getByText("12,500", { exact: true })).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { name: "Provider response" }).parentElement!).getByText("12,500", { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/sandbox:era_sandbox_card/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input, init]) =>
      String(input) === "/reconciliation/txn-reconciliation/verify-provider" && init?.method === "POST"
    );
    expect(call).toBeDefined();
    expect(new Headers(call?.[1]?.headers).get("X-CSRF-Token")).toBe("csrf-reconciliation-token");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({});
  });

  it("offers configured identity providers and a complete account registration form", async () => {
    vi.stubEnv("VITE_TERMS_URL", "https://era.example.test/terms");
    vi.stubEnv("VITE_PRIVACY_URL", "https://era.example.test/privacy");
    vi.stubEnv("VITE_SUPPORT_URL", "https://era.example.test/support");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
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
      if (path === "/v1/auth/register") {
        return new Response(JSON.stringify({
          requiresOtp: true,
          email: "morgan@example.test",
          expiresAt: "2030-01-01T00:00:00.000Z",
          message: "A 6-digit code has been sent to your email address."
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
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

    const googleButton = await screen.findByRole("button", { name: /Sign in with Google/ });
    await waitFor(() => expect(googleButton).toBeEnabled());
    expect(screen.getByRole("button", { name: /Sign in with Apple/ })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute(
      "href",
      "https://era.example.test/terms"
    );
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "https://era.example.test/privacy"
    );
    expect(screen.getByRole("link", { name: "Help and support" })).toHaveAttribute(
      "href",
      "https://era.example.test/support"
    );
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Create an account" })).toBeInTheDocument()
    );
    expect(screen.getByLabelText("Full name")).toBeInTheDocument();
    expect(screen.getByLabelText("Country")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create account with Google/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Morgan Merchant" } });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "morgan@example.test" } });
    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GH" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "StrongPassword123!" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "StrongPassword123!" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/v1/auth/register",
      expect.objectContaining({ method: "POST" })
    ));
    const registerCall = fetchMock.mock.calls.find(([input]) => String(input) === "/v1/auth/register");
    expect(JSON.parse(String(registerCall?.[1]?.body))).toEqual({
      fullName: "Morgan Merchant",
      email: "morgan@example.test",
      countryCode: "GH",
      password: "StrongPassword123!",
      acceptedTerms: true,
      acceptedPrivacy: true
    });
  });

  it("supports direct navigation to the signup route", async () => {
    vi.stubEnv("VITE_TERMS_URL", "");
    vi.stubEnv("VITE_PRIVACY_URL", "");
    vi.stubEnv("VITE_AUTH_TEST_MODE", "false");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/signup"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole("heading", { name: "Create an account" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeDisabled();
    expect(screen.getByText(/legal policy links/)).toBeInTheDocument();
  });

  it("allows explicit test signup without claiming legal consent", async () => {
    vi.stubEnv("VITE_TERMS_URL", "");
    vi.stubEnv("VITE_PRIVACY_URL", "");
    vi.stubEnv("VITE_AUTH_TEST_MODE", "true");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      if (path === "/v1/auth/register") {
        return new Response(JSON.stringify({
          requiresOtp: true,
          email: "test@example.test",
          expiresAt: "2030-01-01T00:00:00.000Z",
          message: "A verification code has been sent.",
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/signup"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText(/test account without recording legal consent/)).toBeInTheDocument();
    const consent = screen.getByRole("checkbox");
    expect(consent).toBeEnabled();
    expect(screen.getByText(/no Terms or Privacy consent will be recorded/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Test User" } });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "test@example.test" } });
    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GH" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "StrongPassword123!" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "StrongPassword123!" } });
    fireEvent.click(consent);
    const submit = screen.getByRole("button", { name: /Create account/ });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/v1/auth/register",
      expect.objectContaining({ method: "POST" })
    ));
    const registerCall = fetchMock.mock.calls.find(([input]) => String(input) === "/v1/auth/register");
    expect(JSON.parse(String(registerCall?.[1]?.body))).toEqual({
      fullName: "Test User",
      email: "test@example.test",
      countryCode: "GH",
      password: "StrongPassword123!",
      acceptedTerms: false,
      acceptedPrivacy: false,
      testSignupAcknowledged: true,
    });
  });

  it("keeps email/password login and its OTP handoff functional", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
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
      if (path === "/v1/auth/login") {
        return new Response(JSON.stringify({
          requiresOtp: true,
          email: "morgan@example.test",
          expiresAt: "2030-01-01T00:00:00.000Z",
          message: "A 6-digit code has been sent to your email address."
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.change(await screen.findByLabelText("Email address"), {
      target: { value: "morgan@example.test" }
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "StrongPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Enter your code" })).toBeInTheDocument();
    const loginCall = fetchMock.mock.calls.find(([input]) => String(input) === "/v1/auth/login");
    expect(JSON.parse(String(loginCall?.[1]?.body))).toEqual({
      email: "morgan@example.test",
      password: "StrongPassword123!"
    });
  });

  it("hides unconfigured providers and keeps third-party signup unavailable", async () => {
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
    expect(screen.queryByRole("button", { name: /Sign in with Google/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sign in with Apple/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Create an account" })).toBeInTheDocument()
    );
    expect(screen.queryByText("Secure sign-in is not available yet.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create account with Google/ })).not.toBeInTheDocument();
  });

  it("renders a configured custom identity provider once", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      if (path === "/auth/oidc/status") {
        return new Response(JSON.stringify({
          configured: true,
          sessionConfigured: true,
          providers: { google: false, apple: false, custom: true },
          missingConfiguration: {
            session: [],
            providers: { google: [], apple: [], custom: [] }
          },
          invalidConfiguration: []
        }), { status: 200 });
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

    expect(await screen.findAllByRole("button", { name: "Continue with secure sign-in" }))
      .toHaveLength(1);
  });

  it("routes a verified user into onboarding without granting workspace access", async () => {
    let sessionRequests = 0;
    let savedBusiness: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        sessionRequests += 1;
        if (sessionRequests === 1) {
          return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
        }
        return new Response(JSON.stringify({
          user: { email: "morgan@example.test", displayName: "Morgan" },
          memberships: [],
          selectedMerchantId: "",
          scopes: [],
          csrfToken: "onboarding-csrf-token",
          environment: "unknown",
          onboardingRequired: true,
        }), { status: 200 });
      }
      if (path === "/v1/auth/verify-otp") {
        return new Response(JSON.stringify({
          emailVerified: true,
          hasMembership: false,
          sessionCreated: true,
          onboardingRequired: true,
          message: "Email verified. Continue to business onboarding."
        }), { status: 200 });
      }
      if (path === "/v1/auth/onboarding/business" && init?.method === "POST") {
        expect(new Headers(init.headers).get("X-CSRF-Token")).toBe("onboarding-csrf-token");
        savedBusiness = {
          legalName: "Example Company",
          tradingName: null,
          country: "GH",
          businessType: "registered_company",
          industry: null,
          kybStatus: "IN_PROGRESS",
        };
        return new Response(JSON.stringify({
          business: savedBusiness,
          access: "onboarding_only",
          message: "Business details saved.",
        }), { status: 201 });
      }
      if (path === "/v1/auth/onboarding/business") {
        return new Response(JSON.stringify({ business: savedBusiness }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/verify-otp?email=morgan@example.test&purpose=signup"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.change(await screen.findByLabelText("Verification code"), {
      target: { value: "123456" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    expect(await screen.findByRole("heading", { name: "Tell us about your business" }))
      .toBeInTheDocument();
    expect(screen.queryByText("Financial summary unavailable for this test.")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Legal business name"), {
      target: { value: "Example Company" }
    });
    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GH" } });
    expect(screen.getByRole("button", { name: "Save business details" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Business type"), {
      target: { value: "registered_company" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Save business details" }));
    expect(await screen.findByText(/Details saved — in progress/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/v1/auth/onboarding/business",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("confirms a single-use email link without retaining its token in the URL", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      if (path === "/v1/auth/verify-email") {
        expect(JSON.parse(String(init?.body))).toEqual({
          email: "morgan@example.test",
          token: "single-use-token",
        });
        return new Response(JSON.stringify({
          emailVerified: true,
          message: "Email address verified successfully.",
        }), { status: 200 });
      }
      if (path === "/auth/oidc/status") {
        return new Response(JSON.stringify({
          configured: false,
          sessionConfigured: false,
          providers: { google: false, apple: false, custom: false },
          missingConfiguration: {
            session: [],
            providers: { google: [], apple: [], custom: [] },
          },
          invalidConfiguration: [],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[
          "/verify-email?email=morgan%40example.test&t=single-use-token",
        ]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByLabelText("Email address")).toHaveValue("morgan@example.test");
    expect(window.location.search).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/v1/auth/verify-email",
        expect.objectContaining({ method: "POST" })
      );
    });
  });

  it("shows resend failures on the OTP screen", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/auth/session") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      if (path === "/v1/auth/resend-otp") {
        return new Response(JSON.stringify({
          error: "email_service_not_configured",
          message: "Email delivery is unavailable."
        }), { status: 503 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/verify-otp?email=morgan@example.test&purpose=login"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Resend code" })).toBeEnabled();
    }, { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Resend code" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Email delivery is unavailable.");
  });

  it("completes password recovery request without revealing account existence", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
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
      if (path === "/v1/auth/password-reset-request") {
        return new Response(JSON.stringify({
          message: "If an account exists, recovery instructions will be sent."
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole("link", { name: "Forgot password?" }));
    fireEvent.change(await screen.findByLabelText("Email address"), {
      target: { value: "morgan@example.test" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send recovery instructions" }));

    expect(await screen.findByText(/This confirmation does not guarantee delivery/)).toBeInTheDocument();
    const resetCall = fetchMock.mock.calls.find(([input]) => String(input) === "/v1/auth/password-reset-request");
    expect(JSON.parse(String(resetCall?.[1]?.body))).toEqual({ email: "morgan@example.test" });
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
