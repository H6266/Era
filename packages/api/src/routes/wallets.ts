import { type NextFunction, type Request, type Response, Router } from "express";
import {
  SUPPORTED_CURRENCIES,
  WalletAccountInactiveError,
  WalletAccountNotFoundError,
  WalletCurrencyMismatchError,
  WalletIdempotencyConflictError,
  WalletInsufficientFundsError,
  WalletSelfTransferError,
} from "@era/engine";
import { z } from "zod";
import { getAuthContext, requireAuth, requireScope } from "../lib/auth.js";
import { buildPlatform } from "../lib/di.js";
import { apiError, apiResponse } from "../middleware/api-response.js";

const router = Router();
const { authPool, walletRepo } = buildPlatform();

const WalletCreateSchema = z.discriminatedUnion("ownerType", [
  z.object({
    ownerType: z.literal("merchant"),
    currency: z.enum(SUPPORTED_CURRENCIES),
  }).strict(),
  z.object({
    ownerType: z.literal("customer"),
    customerId: z.string().trim().min(1).max(255),
    currency: z.enum(SUPPORTED_CURRENCIES),
  }).strict(),
]);

const WalletTransferSchema = z.object({
  destinationWalletId: z.string().trim().min(1).max(255),
  amountMinor: z.string()
    .regex(/^[1-9]\d{0,18}$/)
    .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n, {
      message: "amountMinor exceeds PostgreSQL BIGINT range",
    }),
  idempotencyKey: z.string().trim().min(1).max(255),
}).strict();

function handler(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch((error: unknown) => {
      if (error instanceof WalletAccountNotFoundError) {
        apiError(res, "not_found", error.message, 404, req);
        return;
      }
      if (error instanceof WalletSelfTransferError) {
        apiError(res, "validation_error", error.message, 400, req);
        return;
      }
      if (
        error instanceof WalletAccountInactiveError ||
        error instanceof WalletCurrencyMismatchError ||
        error instanceof WalletInsufficientFundsError
      ) {
        apiError(res, "conflict", error.message, 409, req);
        return;
      }
      if (error instanceof WalletIdempotencyConflictError) {
        apiError(res, "idempotency_key_conflict", error.message, 409, req);
        return;
      }
      next(error);
    });
  };
}

router.get(
  "/wallets",
  requireAuth(authPool),
  requireScope("wallets:read"),
  handler(async (req, res) => {
    const wallets = await walletRepo.listAccounts(getAuthContext(req).merchantId);
    apiResponse(res, { wallets }, 200, req);
  })
);

router.post(
  "/wallets",
  requireAuth(authPool),
  requireScope("wallets:write"),
  handler(async (req, res) => {
    const input = WalletCreateSchema.parse(req.body);
    const result = await walletRepo.createAccount({
      merchantId: getAuthContext(req).merchantId,
      ownerType: input.ownerType,
      customerId: input.ownerType === "customer" ? input.customerId : undefined,
      currency: input.currency,
    });
    apiResponse(res, { wallet: result.account }, result.created ? 201 : 200, req);
  })
);

router.get(
  "/wallets/:id",
  requireAuth(authPool),
  requireScope("wallets:read"),
  handler(async (req, res) => {
    const wallet = await walletRepo.getAccount(getAuthContext(req).merchantId, req.params.id);
    if (!wallet) {
      apiError(res, "not_found", "Wallet account not found", 404, req);
      return;
    }
    apiResponse(res, { wallet }, 200, req);
  })
);

router.post(
  "/wallets/:id/transfers",
  requireAuth(authPool),
  requireScope("wallets:write"),
  handler(async (req, res) => {
    const input = WalletTransferSchema.parse(req.body);
    const result = await walletRepo.transfer({
      merchantId: getAuthContext(req).merchantId,
      sourceWalletId: req.params.id,
      destinationWalletId: input.destinationWalletId,
      amountMinor: BigInt(input.amountMinor),
      idempotencyKey: input.idempotencyKey,
    });
    apiResponse(
      res,
      { transfer: result.transfer, replayed: result.replayed },
      result.replayed ? 200 : 201,
      req
    );
  })
);

export { router };
