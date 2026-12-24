/**
 * ERA v1 Developer Platform routes.
 *
 * Developer accounts, projects, environments, and API keys for third-party
 * integrators building on ERA's payment APIs. Separate from merchant accounts.
 *
 * Authentication: Developer API keys sent via `x-api-key` header.
 * Public routes: developer registration (POST /v1/developers/register).
 */

import { type Request, type Response, Router } from "express";
import { z } from "zod";
import { createHash } from "node:crypto";
import Redis from "ioredis";
import {
  DeveloperRepository,
  DeveloperProjectRepository,
  ProjectEnvironmentRepository,
  DeveloperApiKeyRepository,
  DeveloperApiKeyAuditRepository,
  DeveloperTierRepository,
  authenticateDeveloperApiKey,
  resolveDeveloperIdForProject,
  DeveloperRegisterSchema,
  DeveloperProjectCreateSchema,
  ProjectEnvironmentCreateSchema,
  DeveloperApiKeyCreateSchema,
  type DeveloperAuthContext,
} from "../lib/developer-platform.js";
import { buildPlatform } from "../lib/di.js";
import { apiResponse, apiError } from "../middleware/api-response.js";
import { randomUUID } from "node:crypto";

const router = Router();

/* ------------------------------------------------------------------ */
/* DI                                                                 */
/* ------------------------------------------------------------------ */

const deps = buildPlatform();
const {
  developerRepo,
  developerProjectRepo,
  projectEnvironmentRepo,
  developerApiKeyRepo,
  developerApiKeyAuditRepo,
  developerTierRepo,
  authPool,
  rateLimitRedis,
} = deps;

/* ------------------------------------------------------------------ */
/* Rate limiting                                                      */
/* ------------------------------------------------------------------ */

const DEV_RATE_LIMIT_WINDOW_MS = 60_000;
const DEV_RATE_LIMIT_MAX_REQUESTS = Number(process.env.DEV_API_RATE_LIMIT_PER_MINUTE ?? 120);
const DEV_RATE_LIMIT_IP_MAX_REQUESTS = Number(
  process.env.DEV_API_RATE_LIMIT_PER_IP_PER_MINUTE ?? Math.max(DEV_RATE_LIMIT_MAX_REQUESTS * 5, 600)
);

function hashDeveloperApiKeyForRateLimit(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

async function developerRateLimitMiddleware(
  req: Request,
  res: Response,
  next: (err?: Error) => void
): Promise<void> {
  if (
    (process.env.NODE_ENV !== "production" && process.env.ERA_RATE_LIMIT_ENABLED !== "true") ||
    req.path === "/developers/register" ||
    req.path === "/tiers"
  ) {
    next();
    return;
  }

  const apiKey = req.headers["x-api-key"];
  const buckets = [`era:dev:rate:ip:${req.ip}`];
  const limits = [DEV_RATE_LIMIT_IP_MAX_REQUESTS];
  if (typeof apiKey === "string") {
    buckets.push(`era:dev:rate:key:${hashDeveloperApiKeyForRateLimit(apiKey)}`);
    limits.push(DEV_RATE_LIMIT_MAX_REQUESTS);
  }

  try {
    if (rateLimitRedis.status === "wait") await rateLimitRedis.connect();
    const counts = await rateLimitRedis.eval(
      "local counts = {}; " +
      "for i = 1, #KEYS do " +
      "local count = redis.call('INCR', KEYS[i]); " +
      "if count == 1 then redis.call('PEXPIRE', KEYS[i], ARGV[1]); end; " +
      "counts[i] = count; end; return counts",
      buckets.length,
      ...buckets,
      DEV_RATE_LIMIT_WINDOW_MS
    ) as number[];
    const remaining = Math.min(...counts.map((count, index) => limits[index] - count));
    res.setHeader("RateLimit-Limit", Math.min(...limits));
    res.setHeader("RateLimit-Remaining", Math.max(0, remaining));
    if (counts.some((count, index) => count > limits[index])) {
      res.setHeader("Retry-After", Math.ceil(DEV_RATE_LIMIT_WINDOW_MS / 1000));
      apiError(res, "rate_limit_exceeded", "Rate limit exceeded", 429, req);
      return;
    }
    next();
  } catch (err) {
    next(err instanceof Error ? err : new Error(String(err)));
  }
}

router.use(developerRateLimitMiddleware);

async function requireDeveloperApiKey(
  req: Request,
  res: Response,
  next: (err?: Error) => void
): Promise<void> {
  const apiKey = req.headers["x-api-key"] as string | undefined;
  if (!apiKey) {
    apiError(res, "unauthorized", "Missing or invalid authentication", 401, req);
    return;
  }

  const authCtx = await authenticateDeveloperApiKey(apiKey, deps.authPool);
  if (!authCtx) {
    apiError(res, "unauthorized", "Missing or invalid authentication", 401, req);
    return;
  }

  const developerId = await resolveDeveloperIdForProject(authCtx.projectId, deps.authPool);
  if (!developerId) {
    apiError(res, "forbidden", "Project not found or inactive", 403, req);
    return;
  }

  (req as Request & { devAuth?: DeveloperAuthContext }).devAuth = {
    ...authCtx,
    developerId,
  };
  next();
}

function getRequestId(req: Request): string {
  return (typeof req.id === "string" && req.id.length > 0) ? req.id : "unknown";
}

function requireDevScope(scope: string) {
  return (req: Request, res: Response, next: (err?: Error) => void): void => {
    const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth;
    if (!ctx || (!ctx.scopes.includes(scope) && !ctx.scopes.includes("*"))) {
      apiError(res, "forbidden", `Requires scope: ${scope}`, 403, req);
      return;
    }
    next();
  };
}

/* ------------------------------------------------------------------ */
/* Developer registration (public)                                    */
/* ------------------------------------------------------------------ */

router.post("/developers/register", async (req: Request, res: Response) => {
  const parsed = DeveloperRegisterSchema.parse(req.body);
  const existing = await developerRepo.findByEmail(parsed.email);
  if (existing) {
    apiError(res, "conflict", "A developer account with this email already exists", 409, req);
    return;
  }
  const developer = await developerRepo.create(parsed.email, parsed.displayName);
  apiResponse(res, { developer }, 201, req);
});

/* ------------------------------------------------------------------ */
/* Developer profile                                                  */
/* ------------------------------------------------------------------ */

router.get("/developers/me", requireDeveloperApiKey, async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const developer = await developerRepo.findById(ctx.developerId);
  if (!developer) {
    apiError(res, "not_found", "Developer not found", 404, req);
    return;
  }
  apiResponse(res, { developer }, 200, req);
});

/* ------------------------------------------------------------------ */
/* Projects                                                           */
/* ------------------------------------------------------------------ */

router.get("/projects", requireDeveloperApiKey, async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const projects = await developerProjectRepo.listByDeveloper(ctx.developerId);
  apiResponse(res, { projects }, 200, req);
});

router.post("/projects", requireDeveloperApiKey, requireDevScope("projects:write"), async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const parsed = DeveloperProjectCreateSchema.parse(req.body);

  const tier = await developerTierRepo.findById("starter");
  const projectCount = await developerProjectRepo.countByDeveloper(ctx.developerId);
  if (tier && projectCount >= tier.maxProjects) {
    apiError(res, "forbidden", "Maximum number of projects reached for your tier", 403, req);
    return;
  }

  const project = await developerProjectRepo.create(
    ctx.developerId,
    parsed.name,
    parsed.description,
    parsed.environmentPreference
  );

  const environments = parsed.environmentPreference === "both"
    ? ["sandbox", "live"] as const
    : [parsed.environmentPreference];
  for (const environment of environments) {
    await projectEnvironmentRepo.create(project.id, environment, parsed.rateLimitPerMinute);
  }

  apiResponse(res, { project }, 201, req);
});

router.get("/projects/:id", requireDeveloperApiKey, async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const project = await developerProjectRepo.findById(req.params.id);
  if (!project) {
    apiError(res, "not_found", "Project not found", 404, req);
    return;
  }
  if (project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "Project does not belong to developer", 403, req);
    return;
  }
  apiResponse(res, { project }, 200, req);
});

router.delete("/projects/:id", requireDeveloperApiKey, requireDevScope("projects:write"), async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const project = await developerProjectRepo.findById(req.params.id);
  if (!project) {
    apiError(res, "not_found", "Project not found", 404, req);
    return;
  }
  if (project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "Project does not belong to developer", 403, req);
    return;
  }
  await developerProjectRepo.updateStatus(req.params.id, "deleted");
  res.status(204).send();
});

/* ------------------------------------------------------------------ */
/* Environments                                                       */
/* ------------------------------------------------------------------ */

router.get("/projects/:id/environments", requireDeveloperApiKey, async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const project = await developerProjectRepo.findById(req.params.id);
  if (!project) {
    apiError(res, "not_found", "Project not found", 404, req);
    return;
  }
  if (project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "Project does not belong to developer", 403, req);
    return;
  }
  const environments = await projectEnvironmentRepo.listByProject(req.params.id);
  apiResponse(res, { environments }, 200, req);
});

router.post("/projects/:id/environments", requireDeveloperApiKey, requireDevScope("projects:write"), async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const project = await developerProjectRepo.findById(req.params.id);
  if (!project) {
    apiError(res, "not_found", "Project not found", 404, req);
    return;
  }
  if (project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "Project does not belong to developer", 403, req);
    return;
  }
  const parsed = ProjectEnvironmentCreateSchema.parse(req.body);

  const existing = await projectEnvironmentRepo.findByProjectAndEnvironment(req.params.id, parsed.environment);
  if (existing) {
    apiError(res, "conflict", `${parsed.environment} environment already exists for this project`, 409, req);
    return;
  }

  const environment = await projectEnvironmentRepo.create(
    req.params.id,
    parsed.environment,
    parsed.rateLimitPerMinute
  );
  apiResponse(res, { environment }, 201, req);
});

/* ------------------------------------------------------------------ */
/* API Keys                                                           */
/* ------------------------------------------------------------------ */

router.get("/projects/:id/api-keys", requireDeveloperApiKey, requireDevScope("api_keys:read"), async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const project = await developerProjectRepo.findById(req.params.id);
  if (!project) {
    apiError(res, "not_found", "Project not found", 404, req);
    return;
  }
  if (project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "Project does not belong to developer", 403, req);
    return;
  }
  const keys = await developerApiKeyRepo.listByProject(req.params.id);
  apiResponse(res, { apiKeys: keys }, 200, req);
});

router.post("/projects/:id/api-keys", requireDeveloperApiKey, requireDevScope("api_keys:write"), async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const project = await developerProjectRepo.findById(req.params.id);
  if (!project) {
    apiError(res, "not_found", "Project not found", 404, req);
    return;
  }
  if (project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "Project does not belong to developer", 403, req);
    return;
  }
  const parsed = DeveloperApiKeyCreateSchema.parse(req.body);

  const environment = await projectEnvironmentRepo.findByProjectAndEnvironment(req.params.id, parsed.environment);
  if (!environment) {
    apiError(res, "not_found", `${parsed.environment} environment not found for this project`, 404, req);
    return;
  }

  const tier = await developerTierRepo.findById("starter");
  const keyCount = await developerApiKeyRepo.countByProject(req.params.id);
  if (tier && keyCount >= tier.maxApiKeysPerProject) {
    apiError(res, "forbidden", "Maximum number of API keys reached for your tier", 403, req);
    return;
  }

  const key = await developerApiKeyRepo.create(
    req.params.id,
    parsed.environment,
    parsed.name,
    parsed.scopes ?? ["payments:read", "payments:write"],
    parsed.expiresAt
  );

  await developerApiKeyAuditRepo.record(
    req.params.id,
    key.id,
    ctx.developerId,
    "created",
    getRequestId(req)
  );

  apiResponse(res, { apiKey: key }, 201, req);
});

router.delete("/api-keys/:id", requireDeveloperApiKey, requireDevScope("api_keys:write"), async (req: Request, res: Response) => {
  const ctx = (req as Request & { devAuth?: DeveloperAuthContext }).devAuth!;
  const key = await developerApiKeyRepo.findById(req.params.id);
  if (!key) {
    apiError(res, "not_found", "API key not found", 404, req);
    return;
  }
  const project = await developerProjectRepo.findById(key.projectId);
  if (!project || project.developerId !== ctx.developerId) {
    apiError(res, "forbidden", "API key does not belong to developer", 403, req);
    return;
  }
  await developerApiKeyRepo.revoke(req.params.id);
  await developerApiKeyAuditRepo.record(
    key.projectId,
    req.params.id,
    ctx.developerId,
    "revoked",
    getRequestId(req)
  );
  res.status(204).send();
});

/* ------------------------------------------------------------------ */
/* Tiers                                                              */
/* ------------------------------------------------------------------ */

router.get("/tiers", async (_req: Request, res: Response) => {
  const tiers = await developerTierRepo.list();
  apiResponse(res, { tiers }, 200, _req);
});

const closeEngine = async () => {
  await authPool.end().catch(() => {});
  rateLimitRedis.disconnect();
};

export { router, closeEngine };
