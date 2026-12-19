/**
 * ERA API — Security Hardening (Step 8)
 *
 * IP allowlisting, audit logging for all mutating operations, and
 * API key rotation enforcement.
 */

import { Pool, type PoolClient } from "pg";
import { type Request } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";

export const IpAllowlistSchema = z.object({
  ipAddress: z.string().min(1).max(45),
  note: z.string().max(500).optional(),
}).strict();

export const IpAllowlistUpdateSchema = z.object({
  ipAddress: z.string().min(1).max(45).optional(),
  note: z.string().max(500).optional(),
  active: z.boolean().optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "At least one field must be provided" }
);

export interface IpAllowlistEntry {
  id: string;
  merchantId: string;
  ipAddress: string;
  note: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiAuditEventInput {
  merchantId: string;
  actorApiKeyId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
}

export function getClientIp(req: Request): string | null {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.length > 0) return realIp;
  return req.ip ?? null;
}

export function getUserAgent(req: Request): string | null {
  const ua = req.headers["user-agent"];
  return typeof ua === "string" && ua.length > 0 ? ua : null;
}

export async function isIpAllowed(
  pool: Pool,
  merchantId: string,
  ipAddress: string
): Promise<boolean> {
  const enabled = process.env.ERA_IP_ALLOWLIST_ENABLED === "true";
  if (!enabled) return true;

  const result = await pool.query(
    `SELECT 1 FROM ip_allowlist
     WHERE merchant_id = $1 AND ip_address = $2 AND active = TRUE
     LIMIT 1`,
    [merchantId, ipAddress]
  );
  return result.rows.length > 0;
}

export async function ipAllowlistMiddleware(pool: Pool) {
  return async (req: Request, _res: import("express").Response, next: (err?: Error) => void): Promise<void> => {
    if (process.env.ERA_IP_ALLOWLIST_ENABLED !== "true") {
      next();
      return;
    }
    const ip = getClientIp(req);
    if (!ip) {
      next();
      return;
    }
    // IP allowlist is checked after authentication, so the merchantId is available
    // on the request context. If not yet authenticated, skip here.
    next();
  };
}

export async function recordApiAuditEvent(
  client: PoolClient,
  input: ApiAuditEventInput
): Promise<void> {
  await client.query(
    `INSERT INTO api_audit_events
       (id, merchant_id, actor_api_key_id, actor_user_id, action, resource_type,
        resource_id, request_id, ip_address, user_agent, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      input.requestId,
      input.merchantId,
      input.actorApiKeyId,
      input.actorUserId,
      input.action,
      input.resourceType,
      input.resourceId,
      input.requestId,
      input.ipAddress,
      input.userAgent,
      JSON.stringify(input.metadata),
    ]
  );
}

export async function recordApiAuditEventPool(
  pool: Pool,
  input: ApiAuditEventInput
): Promise<void> {
  await pool.query(
    `INSERT INTO api_audit_events
       (id, merchant_id, actor_api_key_id, actor_user_id, action, resource_type,
        resource_id, request_id, ip_address, user_agent, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      input.requestId,
      input.merchantId,
      input.actorApiKeyId,
      input.actorUserId,
      input.action,
      input.resourceType,
      input.resourceId,
      input.requestId,
      input.ipAddress,
      input.userAgent,
      JSON.stringify(input.metadata),
    ]
  );
}

/**
 * Checks whether an API key row requires rotation based on max_age_days
 * or rotation_required flag. Returns null if the key is fine, or a reason
 * string if rotation is required.
 */
export function checkApiKeyRotation(keyRow: {
  maxAgeDays: number | null;
  rotationRequired: boolean;
  createdAt: Date | null;
}): string | null {
  if (keyRow.rotationRequired) {
    return "key_rotation_required";
  }
  if (keyRow.maxAgeDays && keyRow.createdAt) {
    const maxAgeMs = keyRow.maxAgeDays * 24 * 60 * 60 * 1000;
    const ageMs = Date.now() - keyRow.createdAt.getTime();
    if (ageMs > maxAgeMs) {
      return "key_max_age_exceeded";
    }
  }
  return null;
}

export const AuditActionSchema = z.enum([
  "create", "update", "delete", "rotate", "revoke",
  "initiate_payment", "capture_payment", "refund_payment", "verify_payment",
  "create_transfer", "verify_transfer",
  "create_chargeback", "contest_chargeback", "accept_chargeback", "resolve_chargeback",
  "create_webhook_endpoint", "update_webhook_endpoint", "delete_webhook_endpoint",
  "replay_webhook_delivery",
  "create_refund_policy", "update_refund_policy",
  "create_customer", "update_customer", "delete_customer",
  "create_payment_method", "delete_payment_method",
  "create_checkout_session", "update_checkout_session",
  "create_payment_link", "update_payment_link",
  "create_payout", "update_payout",
  "create_invoice", "update_invoice", "void_invoice",
  "create_invoice_item", "delete_invoice_item",
  "create_report",
  "ip_allowlist_add", "ip_allowlist_update", "ip_allowlist_delete",
]);

export type AuditAction = z.infer<typeof AuditActionSchema>;
