/**
 * ERA v1 Missing Modules routes.
 *
 * Customers, checkout sessions, payment links, payouts, balances, invoices,
 * invoice items, and reports. All merchant-scoped, authenticated via API key.
 */

import { type Request, type Response, Router } from "express";
import type { Currency } from "@era/engine";
import { z } from "zod";
import {
  CustomerRepository,
  CustomerPaymentMethodRepository,
  CheckoutSessionRepository,
  PaymentLinkRepository,
  PayoutRepository,
  MerchantBalanceRepository,
  InvoiceRepository,
  InvoiceItemRepository,
  ReportRepository,
  CustomerCreateSchema,
  CustomerUpdateSchema,
  CustomerPaymentMethodCreateSchema,
  CheckoutSessionCreateSchema,
  PaymentLinkCreateSchema,
  PayoutCreateSchema,
  InvoiceCreateSchema,
  InvoiceItemCreateSchema,
  ReportCreateSchema,
} from "../lib/missing-modules.js";
import { buildPlatform } from "../lib/di.js";
import { apiResponse, apiError } from "../middleware/api-response.js";

const router = Router();

/* ------------------------------------------------------------------ */
/* DI                                                                 */
/* ------------------------------------------------------------------ */

const deps = buildPlatform();
const {
  customerRepo,
  customerPaymentMethodRepo,
  checkoutSessionRepo,
  paymentLinkRepo,
  payoutRepo,
  merchantBalanceRepo,
  invoiceRepo,
  invoiceItemRepo,
  reportRepo,
  reportingRepo,
} = deps;

/* ------------------------------------------------------------------ */
/* Pagination helpers                                                 */
/* ------------------------------------------------------------------ */

function getPaginationQuery(req: Request): { limit: number; offset: number } {
  const limit = Math.min(Math.max(Number(req.query.limit ?? 25), 1), 100);
  const page = Math.max(Number(req.query.page ?? 1), 1);
  return { limit, offset: (page - 1) * limit };
}

function getRequestId(req: Request): string {
  return (typeof req.id === "string" && req.id.length > 0) ? req.id : "unknown";
}

/* ------------------------------------------------------------------ */
/* Customers                                                          */
/* ------------------------------------------------------------------ */

router.get("/customers", async (req: Request, res: Response) => {
  // merchantId comes from auth context; for now require x-merchant-id header
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { limit, offset } = getPaginationQuery(req);
  const { customers, total } = await customerRepo.list(merchantId, limit, offset);
  apiResponse(res, { customers, pagination: { page: Math.floor(offset / limit) + 1, limit, total, totalPages: Math.ceil(total / limit) } }, 200, req);
});

router.post("/customers", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = CustomerCreateSchema.parse(req.body);
  const customer = await customerRepo.create(merchantId, data);
  apiResponse(res, { customer }, 201, req);
});

router.get("/customers/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const customer = await customerRepo.findById(req.params.id, merchantId);
  if (!customer) {
    apiError(res, "not_found", "Customer not found", 404, req);
    return;
  }
  apiResponse(res, { customer }, 200, req);
});

router.patch("/customers/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = CustomerUpdateSchema.parse(req.body);
  const customer = await customerRepo.update(req.params.id, merchantId, data);
  if (!customer) {
    apiError(res, "not_found", "Customer not found", 404, req);
    return;
  }
  apiResponse(res, { customer }, 200, req);
});

router.delete("/customers/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const deleted = await customerRepo.delete(req.params.id, merchantId);
  if (!deleted) {
    apiError(res, "not_found", "Customer not found", 404, req);
    return;
  }
  res.status(204).send();
});

/* ------------------------------------------------------------------ */
/* Customer payment methods                                           */
/* ------------------------------------------------------------------ */

router.get("/customers/:id/payment-methods", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const methods = await customerPaymentMethodRepo.listByCustomer(req.params.id, merchantId);
  apiResponse(res, { paymentMethods: methods }, 200, req);
});

router.post("/customers/:id/payment-methods", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = CustomerPaymentMethodCreateSchema.parse(req.body);
  const method = await customerPaymentMethodRepo.create(req.params.id, merchantId, data);
  apiResponse(res, { paymentMethod: method }, 201, req);
});

router.delete("/customers/:customerId/payment-methods/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const deleted = await customerPaymentMethodRepo.delete(req.params.id, merchantId);
  if (!deleted) {
    apiError(res, "not_found", "Payment method not found", 404, req);
    return;
  }
  res.status(204).send();
});

/* ------------------------------------------------------------------ */
/* Checkout sessions                                                  */
/* ------------------------------------------------------------------ */

router.get("/checkout/sessions", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { limit, offset } = getPaginationQuery(req);
  const { sessions, total } = await checkoutSessionRepo.list(merchantId, limit, offset);
  apiResponse(res, { sessions, pagination: { page: Math.floor(offset / limit) + 1, limit, total, totalPages: Math.ceil(total / limit) } }, 200, req);
});

router.post("/checkout/sessions", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = CheckoutSessionCreateSchema.parse(req.body);
  const session = await checkoutSessionRepo.create(merchantId, data);
  apiResponse(res, { session }, 201, req);
});

router.get("/checkout/sessions/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const session = await checkoutSessionRepo.findById(req.params.id, merchantId);
  if (!session) {
    apiError(res, "not_found", "Checkout session not found", 404, req);
    return;
  }
  apiResponse(res, { session }, 200, req);
});

router.patch("/checkout/sessions/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { status } = z.object({ status: z.enum(["open", "completed", "expired", "canceled"]) }).strict().parse(req.body);
  const session = await checkoutSessionRepo.updateStatus(req.params.id, merchantId, status);
  if (!session) {
    apiError(res, "not_found", "Checkout session not found", 404, req);
    return;
  }
  apiResponse(res, { session }, 200, req);
});

/* ------------------------------------------------------------------ */
/* Payment links                                                      */
/* ------------------------------------------------------------------ */

router.get("/payment-links", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { limit, offset } = getPaginationQuery(req);
  const { links, total } = await paymentLinkRepo.list(merchantId, limit, offset);
  apiResponse(res, { links, pagination: { page: Math.floor(offset / limit) + 1, limit, total, totalPages: Math.ceil(total / limit) } }, 200, req);
});

router.post("/payment-links", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = PaymentLinkCreateSchema.parse(req.body);
  const link = await paymentLinkRepo.create(merchantId, data);
  apiResponse(res, { link }, 201, req);
});

router.get("/payment-links/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const link = await paymentLinkRepo.findById(req.params.id, merchantId);
  if (!link) {
    apiError(res, "not_found", "Payment link not found", 404, req);
    return;
  }
  apiResponse(res, { link }, 200, req);
});

router.patch("/payment-links/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { status } = z.object({ status: z.enum(["active", "disabled", "expired"]) }).strict().parse(req.body);
  const link = await paymentLinkRepo.updateStatus(req.params.id, merchantId, status);
  if (!link) {
    apiError(res, "not_found", "Payment link not found", 404, req);
    return;
  }
  apiResponse(res, { link }, 200, req);
});

/* ------------------------------------------------------------------ */
/* Payouts                                                            */
/* ------------------------------------------------------------------ */

router.get("/payouts", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { limit, offset } = getPaginationQuery(req);
  const { payouts, total } = await payoutRepo.list(merchantId, limit, offset);
  apiResponse(res, { payouts, pagination: { page: Math.floor(offset / limit) + 1, limit, total, totalPages: Math.ceil(total / limit) } }, 200, req);
});

router.post("/payouts", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = PayoutCreateSchema.parse(req.body);
  const payout = await payoutRepo.create(merchantId, data);
  apiResponse(res, { payout }, 201, req);
});

router.get("/payouts/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const payout = await payoutRepo.findById(req.params.id, merchantId);
  if (!payout) {
    apiError(res, "not_found", "Payout not found", 404, req);
    return;
  }
  apiResponse(res, { payout }, 200, req);
});

router.patch("/payouts/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { status, providerReference, failureReason } = z.object({
    status: z.enum(["pending", "authorized", "processing", "payout_initiated", "completed", "paid", "failed", "canceled", "cancelled"]),
    providerReference: z.string().optional(),
    failureReason: z.string().optional(),
  }).strict().parse(req.body);
  const payout = await payoutRepo.updateStatus(req.params.id, merchantId, status, providerReference, failureReason);
  if (!payout) {
    apiError(res, "not_found", "Payout not found", 404, req);
    return;
  }
  apiResponse(res, { payout }, 200, req);
});

/* ------------------------------------------------------------------ */
/* Balances                                                           */
/* ------------------------------------------------------------------ */

router.get("/balances", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const balances = await merchantBalanceRepo.list(merchantId);
  apiResponse(res, { balances }, 200, req);
});

router.get("/balances/:currency", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const currency = req.params.currency as Currency;
  const balance = await merchantBalanceRepo.getOrCreate(merchantId, currency);
  apiResponse(res, { balance }, 200, req);
});

router.post("/balances/:currency/credit", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const currency = req.params.currency as Currency;
  const { amount } = z.object({ amount: z.number().int().positive().safe() }).strict().parse(req.body);
  const balance = await merchantBalanceRepo.credit(merchantId, currency, amount);
  apiResponse(res, { balance }, 200, req);
});

router.post("/balances/:currency/debit", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const currency = req.params.currency as Currency;
  const { amount } = z.object({ amount: z.number().int().positive().safe() }).strict().parse(req.body);
  const balance = await merchantBalanceRepo.debit(merchantId, currency, amount);
  if (!balance) {
    apiError(res, "conflict", "Insufficient available balance", 409, req);
    return;
  }
  apiResponse(res, { balance }, 200, req);
});

/* ------------------------------------------------------------------ */
/* Invoices                                                           */
/* ------------------------------------------------------------------ */

router.get("/invoices", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { limit, offset } = getPaginationQuery(req);
  const { invoices, total } = await invoiceRepo.list(merchantId, limit, offset);
  apiResponse(res, { invoices, pagination: { page: Math.floor(offset / limit) + 1, limit, total, totalPages: Math.ceil(total / limit) } }, 200, req);
});

router.post("/invoices", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = InvoiceCreateSchema.parse(req.body);
  const invoice = await invoiceRepo.create(merchantId, data);
  apiResponse(res, { invoice }, 201, req);
});

router.get("/invoices/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const invoice = await invoiceRepo.findById(req.params.id, merchantId);
  if (!invoice) {
    apiError(res, "not_found", "Invoice not found", 404, req);
    return;
  }
  const items = await invoiceItemRepo.listByInvoice(req.params.id);
  apiResponse(res, { invoice, items }, 200, req);
});

router.patch("/invoices/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { status } = z.object({ status: z.enum(["draft", "open", "paid", "void", "uncollectible"]) }).strict().parse(req.body);
  const invoice = await invoiceRepo.updateStatus(req.params.id, merchantId, status);
  if (!invoice) {
    apiError(res, "not_found", "Invoice not found", 404, req);
    return;
  }
  apiResponse(res, { invoice }, 200, req);
});

/* ------------------------------------------------------------------ */
/* Invoice items                                                      */
/* ------------------------------------------------------------------ */

router.post("/invoices/:id/items", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const invoice = await invoiceRepo.findById(req.params.id, merchantId);
  if (!invoice) {
    apiError(res, "not_found", "Invoice not found", 404, req);
    return;
  }
  const data = InvoiceItemCreateSchema.parse(req.body);
  const item = await invoiceItemRepo.create(req.params.id, data);
  apiResponse(res, { item }, 201, req);
});

/* ------------------------------------------------------------------ */
/* Reports                                                            */
/* ------------------------------------------------------------------ */

router.get("/reports", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const { limit, offset } = getPaginationQuery(req);
  const { reports, total } = await reportRepo.list(merchantId, limit, offset);
  apiResponse(res, { reports, pagination: { page: Math.floor(offset / limit) + 1, limit, total, totalPages: Math.ceil(total / limit) } }, 200, req);
});

router.post("/reports", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const data = ReportCreateSchema.parse(req.body);
  const report = await reportRepo.create(merchantId, data);
  const generated = await reportRepo.generate(report.id, merchantId);
  apiResponse(res, { report: generated }, 201, req);
});

router.get("/reporting/dashboard", async (req: Request, res: Response) => {
  const merchantId = req.headers["x-merchant-id"] as string | undefined;
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const query = z.object({
    currency: z.enum(["USD","NGN","GHS","KES","UGX","ZAR","EUR","GBP"]).optional(),
    dateFrom: z.string().datetime().optional(),
    dateTo: z.string().datetime().optional(),
  }).strict().parse(req.query);
  const dashboard = await reportingRepo.getDashboard(
    merchantId,
    query.currency,
    query.dateFrom,
    query.dateTo
  );
  apiResponse(res, { dashboard }, 200, req);
});

router.get("/dashboard", async (req: Request, res: Response) => {
  const merchantId = req.headers["x-merchant-id"] as string | undefined;
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const query = z.object({
    currency: z.enum(["USD","NGN","GHS","KES","UGX","ZAR","EUR","GBP"]).optional(),
    dateFrom: z.string().datetime().optional(),
    dateTo: z.string().datetime().optional(),
  }).strict().parse(req.query);
  const dashboard = await reportingRepo.getDashboard(
    merchantId,
    query.currency,
    query.dateFrom,
    query.dateTo
  );
  apiResponse(res, { dashboard }, 200, req);
});

router.get("/reports/:id/download", async (req: Request, res: Response) => {
  const merchantId = req.headers["x-merchant-id"] as string | undefined;
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const download = await reportRepo.download(req.params.id, merchantId, token);
  if (!download) {
    apiError(res, "not_found", "Report download unavailable or expired", 404, req);
    return;
  }
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="era-${req.params.id}.csv"`);
  res.send(download.csv);
});

router.get("/reports/:id", async (req: Request, res: Response) => {
  const merchantId = (req.headers["x-merchant-id"] as string | undefined);
  if (!merchantId) {
    apiError(res, "unauthorized", "Missing merchant context", 401, req);
    return;
  }
  const report = await reportRepo.findById(req.params.id, merchantId);
  if (!report) {
    apiError(res, "not_found", "Report not found", 404, req);
    return;
  }
  apiResponse(res, { report }, 200, req);
});

const closeEngine = async () => {
  // Reuses the same pool from buildPlatform; no-op here since close is handled in index.ts
};

export { router, closeEngine };
