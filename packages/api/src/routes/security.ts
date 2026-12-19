/**
 * ERA v1 Security routes (Step 8).
 *
 * IP allowlist management and audit log query endpoints.
 * All routes require authentication and are merchant-scoped.
 */

import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  IpAllowlistSchema,
  IpAllowlistUpdateSchema,
  type IpAllowlistEntry,
  type ApiAuditEventInput,
  recordApiAuditEventPool,
  getClientIp,
  getUserAgent,
} from "../lib/security.js";
import { buildPlatform, type PlatformDeps } from "../lib/di.js";
import {
  authenticate,
  requireAuth,
  requireScope,
  getAuthContext,
  hashApiKey,
  type AuthContext as AuthContextType,
} from "../lib/auth.js";
import { MerchantPageQuerySchema } from "../lib/schemas.js";
import { apiResponse, apiError } from "../middleware/api-response.js";

const router = Router();

const deps: PlatformDeps = buildPlatform();
const { authPool } = deps;

function getRequestId(req: Request): string {
  return (typeof req.id === "string" && req.id.length > 0) ? req.id : "unknown";
}

function handler(
  fn: (req: Request, res: Response) => Promise<unknown>
) {
  return (req: Request, res: Response, next: (err?: Error) => void) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

/* ------------------------------------------------------------------ */
/* IP Allowlist                                                       */
/* ------------------------------------------------------------------ */

router.get("/security/ip-allowlist", requireAuth(authPool), requireScope("operations:read"), handler(async (req, res) => {
  const { merchantId } = getAuthContext(req);
  const result = await authPool.query(
    `SELECT id, merchant_id AS merchantId, ip_address AS ipAddress, note, active,
            created_at AS createdAt, updated_at AS updatedAt
     FROM ip_allowlist
     WHERE merchant_id = $1
     ORDER BY created_at DESC`,
    [merchantId]
  );
  apiResponse(res, { ipAllowlist: result.rows }, 200, req);
}));

router.post("/security/ip-allowlist", requireAuth(authPool), requireScope("operations:write"), handler(async (req: Request, res: Response) => {
  const context = getAuthContext(req);
  const parsed = IpAllowlistSchema.parse(req.body);
  const id = randomUUID();
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const userAgent = getUserAgent(req);

  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO ip_allowlist (id, merchant_id, ip_address, note)
       VALUES ($1, $2, $3, $4)`,
      [id, context.merchantId, parsed.ipAddress, parsed.note ?? null]
    );
    await recordApiAuditEventPool(authPool, {
      merchantId: context.merchantId,
      actorApiKeyId: context.apiKeyId ?? null,
      actorUserId: context.userId ?? null,
      action: "ip_allowlist_add",
      resourceType: "ip_allowlist",
      resourceId: id,
      requestId,
      ipAddress: ip,
      userAgent,
      metadata: { ipAddress: parsed.ipAddress, note: parsed.note ?? null },
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const row = await authPool.query(
    `SELECT id, merchant_id AS merchantId, ip_address AS ipAddress, note, active,
            created_at AS createdAt, updated_at AS updatedAt
     FROM ip_allowlist WHERE id = $1`,
    [id]
  );
  apiResponse(res, { ipAllowlist: row.rows[0] }, 201, req);
}));

router.get("/security/ip-allowlist/:id", requireAuth(authPool), requireScope("operations:read"), handler(async (req, res) => {
  const { merchantId } = getAuthContext(req);
  const result = await authPool.query(
    `SELECT id, merchant_id AS merchantId, ip_address AS ipAddress, note, active,
            created_at AS createdAt, updated_at AS updatedAt
     FROM ip_allowlist
     WHERE id = $1 AND merchant_id = $2`,
    [req.params.id, merchantId]
  );
  if (!result.rows[0]) {
    apiError(res, "not_found", "IP allowlist entry not found", 404, req);
    return;
  }
  apiResponse(res, { ipAllowlist: result.rows[0] }, 200, req);
}));

router.patch("/security/ip-allowlist/:id", requireAuth(authPool), requireScope("operations:write"), handler(async (req: Request, res: Response) => {
  const context = getAuthContext(req);
  const parsed = IpAllowlistUpdateSchema.parse(req.body);
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const userAgent = getUserAgent(req);

  const existing = await authPool.query(
    `SELECT id FROM ip_allowlist WHERE id = $1 AND merchant_id = $2`,
    [req.params.id, context.merchantId]
  );
  if (!existing.rows[0]) {
    apiError(res, "not_found", "IP allowlist entry not found", 404, req);
    return;
  }

  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    const updates: string[] = [];
    const values: Array<string | number | boolean> = [];
    let paramIndex = 1;
    if (parsed.ipAddress !== undefined) {
      updates.push(`ip_address = $${paramIndex++}`);
      values.push(parsed.ipAddress);
    }
    if (parsed.note !== undefined) {
      updates.push(`note = $${paramIndex++}`);
      values.push(parsed.note);
    }
    if (parsed.active !== undefined) {
      updates.push(`active = $${paramIndex++}`);
      values.push(parsed.active);
    }
    updates.push(`updated_at = NOW()`);
    values.push(req.params.id, context.merchantId);
    await client.query(
      `UPDATE ip_allowlist SET ${updates.join(", ")} WHERE id = $${paramIndex++} AND merchant_id = $${paramIndex}`,
      values
    );
    await recordApiAuditEventPool(authPool, {
      merchantId: context.merchantId,
      actorApiKeyId: context.apiKeyId ?? null,
      actorUserId: context.userId ?? null,
      action: "ip_allowlist_update",
      resourceType: "ip_allowlist",
      resourceId: req.params.id,
      requestId,
      ipAddress: ip,
      userAgent,
      metadata: parsed,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const row = await authPool.query(
    `SELECT id, merchant_id AS merchantId, ip_address AS ipAddress, note, active,
            created_at AS createdAt, updated_at AS updatedAt
     FROM ip_allowlist WHERE id = $1 AND merchant_id = $2`,
    [req.params.id, context.merchantId]
  );
  apiResponse(res, { ipAllowlist: row.rows[0] }, 200, req);
}));

router.delete("/security/ip-allowlist/:id", requireAuth(authPool), requireScope("operations:write"), handler(async (req: Request, res: Response) => {
  const context = getAuthContext(req);
  const requestId = getRequestId(req);
  const ip = getClientIp(req);
  const userAgent = getUserAgent(req);

  const result = await authPool.query(
    `DELETE FROM ip_allowlist
     WHERE id = $1 AND merchant_id = $2
     RETURNING id`,
    [req.params.id, context.merchantId]
  );
  if (!result.rows[0]) {
    apiError(res, "not_found", "IP allowlist entry not found", 404, req);
    return;
  }

  await recordApiAuditEventPool(authPool, {
    merchantId: context.merchantId,
    actorApiKeyId: context.apiKeyId ?? null,
    actorUserId: context.userId ?? null,
    action: "ip_allowlist_delete",
    resourceType: "ip_allowlist",
    resourceId: req.params.id,
    requestId,
    ipAddress: ip,
    userAgent,
    metadata: { deletedIpAllowlistId: req.params.id },
  });

  res.status(204).send();
}));

/* ------------------------------------------------------------------ */
/* Audit Log                                                          */
/* ------------------------------------------------------------------ */

const AuditLogQuerySchema = MerchantPageQuerySchema.extend({
  action: z.string().optional(),
  resourceType: z.string().optional(),
  resourceId: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
}).strict();

router.get("/security/audit-log", requireAuth(authPool), requireScope("operations:read"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const filters = AuditLogQuerySchema.parse(req.query);
  const values: Array<string | number> = [context.merchantId];
  const clauses = ["merchant_id = $1"];
  const addValue = (value: string | number): string => {
    values.push(value);
    return `$${values.length}`;
  };
  if (filters.action) clauses.push(`action = ${addValue(filters.action)}`);
  if (filters.resourceType) clauses.push(`resource_type = ${addValue(filters.resourceType)}`);
  if (filters.resourceId) clauses.push(`resource_id = ${addValue(filters.resourceId)}`);
  if (filters.from) clauses.push(`created_at >= ${addValue(filters.from)}`);
  if (filters.to) clauses.push(`created_at <= ${addValue(filters.to)}`);
  const whereClause = clauses.join(" AND ");
  const count = await authPool.query(
    `SELECT COUNT(*)::TEXT AS total FROM api_audit_events WHERE ${whereClause}`,
    values
  );
  const pageValues = [...values];
  pageValues.push(filters.limit, (filters.page - 1) * filters.limit);
  const events = await authPool.query(
    `SELECT id, actor_api_key_id AS actorApiKeyId, actor_user_id AS actorUserId,
            action, resource_type AS resourceType, resource_id AS resourceId,
            request_id AS requestId, ip_address AS ipAddress, user_agent AS userAgent,
            metadata, created_at AS createdAt
     FROM api_audit_events
     WHERE ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues
  );
  const total = Number(count.rows[0].total);
  apiResponse(res, {
    events: events.rows.map((row) => ({
      ...row,
      metadata: typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata,
    })),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  }, 200, req);
}));

export { router };
