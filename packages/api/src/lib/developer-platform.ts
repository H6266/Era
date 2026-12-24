/**
 * ERA Developer Platform — Library
 *
 * Developer accounts, projects, environments, and API keys for third-party
 * integrators building on ERA's payment APIs. Separate from merchant accounts.
 */

import { Pool, type PoolClient } from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface Developer {
  id: string;
  email: string;
  displayName: string;
  status: "active" | "suspended" | "pending";
  tierId: string;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeveloperProject {
  id: string;
  developerId: string;
  name: string;
  description: string | null;
  status: "active" | "suspended" | "deleted";
  environmentPreference: "sandbox" | "live" | "both";
  createdAt: string;
  updatedAt: string;
}

export interface ProjectEnvironment {
  id: string;
  projectId: string;
  environment: "sandbox" | "live";
  status: "active" | "suspended";
  rateLimitPerMinute: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeveloperApiKey {
  id: string;
  projectId: string;
  environment: "sandbox" | "live";
  keyPrefix: string;
  name: string;
  scopes: string[];
  status: "active" | "revoked" | "expired";
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  /** Only returned on creation — never again */
  keyValue?: string;
}

export interface DeveloperAuthContext {
  developerId: string;
  projectId: string;
  environment: "sandbox" | "live";
  apiKeyId: string;
  authType: "developer_api_key";
  scopes: string[];
}

export interface DeveloperTier {
  id: string;
  name: string;
  rateLimitPerMinute: number;
  maxProjects: number;
  maxApiKeysPerProject: number;
  features: string[];
}

/* ------------------------------------------------------------------ */
/* Validation schemas                                                 */
/* ------------------------------------------------------------------ */

export const DeveloperRegisterSchema = z.object({
  email: z.string().trim().email().max(320),
  displayName: z.string().trim().min(1).max(100),
});

export const DeveloperProjectCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).optional(),
  environmentPreference: z.enum(["sandbox", "live", "both"]).default("sandbox"),
  rateLimitPerMinute: z.coerce.number().int().min(1).max(10_000).default(100),
}).strict();

export const ProjectEnvironmentCreateSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  rateLimitPerMinute: z.coerce.number().int().min(1).max(10_000).default(100),
}).strict();

export const DeveloperApiKeyCreateSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.string()).min(1).max(50).optional(),
  expiresAt: z.string().datetime().optional(),
}).strict().refine(
  (value) => !value.expiresAt || new Date(value.expiresAt).getTime() > Date.now(),
  { message: "expiresAt must be in the future", path: ["expiresAt"] }
);

/* ------------------------------------------------------------------ */
/* Hashing                                                            */
/* ------------------------------------------------------------------ */

function hashDeveloperApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

function createDeveloperApiKeyMaterial(): { value: string; hash: string; prefix: string } {
  const value = `era_dev_${randomBytes(32).toString("base64url")}`;
  return {
    value,
    hash: hashDeveloperApiKey(value),
    prefix: value.slice(0, 12),
  };
}

/* ------------------------------------------------------------------ */
/* Repositories                                                       */
/* ------------------------------------------------------------------ */

export class DeveloperRepository {
  constructor(private readonly pool: Pool) {}

  async create(email: string, displayName: string, tierId = "starter"): Promise<Developer> {
    const id = randomUUID();
    const result = await this.pool.query(
      `INSERT INTO developers (id, email, display_name, status, tier_id, email_verified)
       VALUES ($1, $2, $3, 'pending', $4, FALSE)
       RETURNING id, email, display_name, status, tier_id, email_verified, created_at, updated_at`,
      [id, email, displayName, tierId]
    );
    return this.mapDeveloper(result.rows[0]);
  }

  async findByEmail(email: string): Promise<Developer | null> {
    const result = await this.pool.query(
      `SELECT id, email, display_name, status, tier_id, email_verified, created_at, updated_at
       FROM developers WHERE email = $1`,
      [email]
    );
    if (!result.rows[0]) return null;
    return this.mapDeveloper(result.rows[0]);
  }

  async findById(id: string): Promise<Developer | null> {
    const result = await this.pool.query(
      `SELECT id, email, display_name, status, tier_id, email_verified, created_at, updated_at
       FROM developers WHERE id = $1`,
      [id]
    );
    if (!result.rows[0]) return null;
    return this.mapDeveloper(result.rows[0]);
  }

  async list(): Promise<Developer[]> {
    const result = await this.pool.query(
      `SELECT id, email, display_name, status, tier_id, email_verified, created_at, updated_at
       FROM developers ORDER BY created_at DESC`
    );
    return result.rows.map((row) => this.mapDeveloper(row));
  }

  async updateStatus(id: string, status: "active" | "suspended" | "pending"): Promise<void> {
    await this.pool.query(
      `UPDATE developers SET status = $2, updated_at = NOW() WHERE id = $1`,
      [id, status]
    );
  }

  private mapDeveloper(row: {
    id: string; email: string; display_name: string; status: string; tier_id: string;
    email_verified: boolean; created_at: Date; updated_at: Date;
  }): Developer {
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      status: row.status as Developer["status"],
      tierId: row.tier_id,
      emailVerified: row.email_verified,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class DeveloperProjectRepository {
  constructor(private readonly pool: Pool) {}

  async create(
    developerId: string,
    name: string,
    description: string | undefined,
    environmentPreference: DeveloperProject["environmentPreference"]
  ): Promise<DeveloperProject> {
    const id = randomUUID();
    const result = await this.pool.query(
      `INSERT INTO developer_projects (id, developer_id, name, description, status, environment_preference)
       VALUES ($1, $2, $3, $4, 'active', $5)
       RETURNING id, developer_id, name, description, status, environment_preference, created_at, updated_at`,
      [id, developerId, name, description ?? null, environmentPreference]
    );
    return this.mapProject(result.rows[0]);
  }

  async listByDeveloper(developerId: string): Promise<DeveloperProject[]> {
    const result = await this.pool.query(
      `SELECT id, developer_id, name, description, status, environment_preference, created_at, updated_at
       FROM developer_projects WHERE developer_id = $1 AND status != 'deleted'
       ORDER BY created_at DESC`,
      [developerId]
    );
    return result.rows.map((row) => this.mapProject(row));
  }

  async findById(id: string): Promise<DeveloperProject | null> {
    const result = await this.pool.query(
      `SELECT id, developer_id, name, description, status, environment_preference, created_at, updated_at
       FROM developer_projects WHERE id = $1 AND status != 'deleted'`,
      [id]
    );
    if (!result.rows[0]) return null;
    return this.mapProject(result.rows[0]);
  }

  async countByDeveloper(developerId: string): Promise<number> {
    const result = await this.pool.query(
      `SELECT COUNT(*)::TEXT AS count FROM developer_projects WHERE developer_id = $1 AND status != 'deleted'`,
      [developerId]
    );
    return Number(result.rows[0].count);
  }

  async updateStatus(id: string, status: "active" | "suspended" | "deleted"): Promise<void> {
    await this.pool.query(
      `UPDATE developer_projects SET status = $2, updated_at = NOW() WHERE id = $1`,
      [id, status]
    );
  }

  private mapProject(row: {
    id: string; developer_id: string; name: string; description: string | null;
    status: string; environment_preference: string; created_at: Date; updated_at: Date;
  }): DeveloperProject {
    return {
      id: row.id,
      developerId: row.developer_id,
      name: row.name,
      description: row.description,
      status: row.status as DeveloperProject["status"],
      environmentPreference: row.environment_preference as DeveloperProject["environmentPreference"],
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class ProjectEnvironmentRepository {
  constructor(private readonly pool: Pool) {}

  async create(projectId: string, environment: "sandbox" | "live", rateLimitPerMinute: number): Promise<ProjectEnvironment> {
    const id = randomUUID();
    const result = await this.pool.query(
      `INSERT INTO project_environments (id, project_id, environment, status, rate_limit_per_minute)
       VALUES ($1, $2, $3, 'active', $4)
       RETURNING id, project_id, environment, status, rate_limit_per_minute, created_at, updated_at`,
      [id, projectId, environment, rateLimitPerMinute]
    );
    return this.mapEnvironment(result.rows[0]);
  }

  async listByProject(projectId: string): Promise<ProjectEnvironment[]> {
    const result = await this.pool.query(
      `SELECT id, project_id, environment, status, rate_limit_per_minute, created_at, updated_at
       FROM project_environments WHERE project_id = $1
       ORDER BY environment`,
      [projectId]
    );
    return result.rows.map((row) => this.mapEnvironment(row));
  }

  async findByProjectAndEnvironment(projectId: string, environment: "sandbox" | "live"): Promise<ProjectEnvironment | null> {
    const result = await this.pool.query(
      `SELECT id, project_id, environment, status, rate_limit_per_minute, created_at, updated_at
       FROM project_environments WHERE project_id = $1 AND environment = $2`,
      [projectId, environment]
    );
    if (!result.rows[0]) return null;
    return this.mapEnvironment(result.rows[0]);
  }

  async updateStatus(id: string, status: "active" | "suspended"): Promise<void> {
    await this.pool.query(
      `UPDATE project_environments SET status = $2, updated_at = NOW() WHERE id = $1`,
      [id, status]
    );
  }

  private mapEnvironment(row: {
    id: string; project_id: string; environment: string; status: string; rate_limit_per_minute: number;
    created_at: Date; updated_at: Date;
  }): ProjectEnvironment {
    return {
      id: row.id,
      projectId: row.project_id,
      environment: row.environment as ProjectEnvironment["environment"],
      status: row.status as ProjectEnvironment["status"],
      rateLimitPerMinute: row.rate_limit_per_minute,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class DeveloperApiKeyRepository {
  constructor(private readonly pool: Pool) {}

  async create(projectId: string, environment: "sandbox" | "live", name: string, scopes: string[], expiresAt?: string): Promise<DeveloperApiKey & { keyValue: string }> {
    const { value, hash, prefix } = createDeveloperApiKeyMaterial();
    const id = randomUUID();
    const result = await this.pool.query(
      `INSERT INTO developer_api_keys (id, project_id, environment, key_hash, key_prefix, name, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, project_id, environment, key_prefix, name, scopes, status, expires_at, last_used_at, created_at`,
      [id, projectId, environment, hash, prefix, name, scopes, expiresAt ?? null]
    );
    const row = result.rows[0];
    return {
      ...this.mapApiKey(row),
      keyValue: value,
    };
  }

  async listByProject(projectId: string): Promise<DeveloperApiKey[]> {
    const result = await this.pool.query(
      `SELECT id, project_id, environment, key_prefix, name, scopes, status, expires_at, last_used_at, created_at
       FROM developer_api_keys WHERE project_id = $1
       ORDER BY created_at DESC`,
      [projectId]
    );
    return result.rows.map((row) => this.mapApiKey(row));
  }

  async findById(id: string): Promise<DeveloperApiKey | null> {
    const result = await this.pool.query(
      `SELECT id, project_id, environment, key_prefix, name, scopes, status, expires_at, last_used_at, created_at
       FROM developer_api_keys WHERE id = $1`,
      [id]
    );
    if (!result.rows[0]) return null;
    return this.mapApiKey(result.rows[0]);
  }

  async findByHash(keyHash: string): Promise<{ key: DeveloperApiKey; projectId: string; environment: "sandbox" | "live" } | null> {
    const result = await this.pool.query(
      `SELECT dak.id, dak.project_id, dak.environment, dak.key_prefix, dak.name, dak.scopes,
              dak.status, dak.expires_at, dak.last_used_at, dak.created_at
       FROM developer_api_keys dak
       WHERE dak.key_hash = $1 AND dak.status = 'active'
         AND (dak.expires_at IS NULL OR dak.expires_at > NOW())`,
      [keyHash]
    );
    if (!result.rows[0]) return null;
    const row = result.rows[0];
    return {
      key: this.mapApiKey(row),
      projectId: row.project_id,
      environment: row.environment as "sandbox" | "live",
    };
  }

  async updateLastUsed(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE developer_api_keys SET last_used_at = NOW() WHERE id = $1`,
      [id]
    );
  }

  async revoke(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE developer_api_keys SET status = 'revoked', updated_at = NOW() WHERE id = $1`,
      [id]
    );
  }

  async countByProject(projectId: string): Promise<number> {
    const result = await this.pool.query(
      `SELECT COUNT(*)::TEXT AS count FROM developer_api_keys WHERE project_id = $1 AND status = 'active'`,
      [projectId]
    );
    return Number(result.rows[0].count);
  }

  private mapApiKey(row: {
    id: string; project_id: string; environment: string; key_prefix: string; name: string;
    scopes: string[]; status: string; expires_at: Date | null; last_used_at: Date | null; created_at: Date;
  }): DeveloperApiKey {
    return {
      id: row.id,
      projectId: row.project_id,
      environment: row.environment as DeveloperApiKey["environment"],
      keyPrefix: row.key_prefix,
      name: row.name,
      scopes: row.scopes,
      status: row.status as DeveloperApiKey["status"],
      expiresAt: row.expires_at?.toISOString() ?? null,
      lastUsedAt: row.last_used_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
    };
  }
}

export class DeveloperApiKeyAuditRepository {
  constructor(private readonly pool: Pool) {}

  async record(
    projectId: string,
    apiKeyId: string,
    actorDeveloperId: string,
    action: "created" | "rotated" | "revoked",
    correlationId: string
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO developer_api_key_audit_events (id, project_id, api_key_id, actor_developer_id, action, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), projectId, apiKeyId, actorDeveloperId, action, correlationId]
    );
  }
}

/* ------------------------------------------------------------------ */
/* Tier lookup                                                        */
/* ------------------------------------------------------------------ */

export class DeveloperTierRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<DeveloperTier | null> {
    const result = await this.pool.query(
      `SELECT id, name, rate_limit_per_minute, max_projects, max_api_keys_per_project, features
       FROM developer_tiers WHERE id = $1`,
      [id]
    );
    if (!result.rows[0]) return null;
    return {
      id: result.rows[0].id,
      name: result.rows[0].name,
      rateLimitPerMinute: result.rows[0].rate_limit_per_minute,
      maxProjects: result.rows[0].max_projects,
      maxApiKeysPerProject: result.rows[0].max_api_keys_per_project,
      features: result.rows[0].features,
    };
  }

  async list(): Promise<DeveloperTier[]> {
    const result = await this.pool.query(
      `SELECT id, name, rate_limit_per_minute, max_projects, max_api_keys_per_project, features
       FROM developer_tiers ORDER BY name`
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      rateLimitPerMinute: row.rate_limit_per_minute,
      maxProjects: row.max_projects,
      maxApiKeysPerProject: row.max_api_keys_per_project,
      features: row.features,
    }));
  }
}

/* ------------------------------------------------------------------ */
/* Authentication                                                     */
/* ------------------------------------------------------------------ */

export async function authenticateDeveloperApiKey(
  apiKey: string,
  pool: Pool
): Promise<DeveloperAuthContext | null> {
  const keyHash = hashDeveloperApiKey(apiKey);
  const result = await pool.query(
    `SELECT dak.id, dak.project_id, dak.environment, dak.scopes
     FROM developer_api_keys dak
     WHERE dak.key_hash = $1
       AND dak.status = 'active'
       AND (dak.expires_at IS NULL OR dak.expires_at > NOW())`,
    [keyHash]
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  await pool.query(
    `UPDATE developer_api_keys SET last_used_at = NOW() WHERE id = $1`,
    [row.id]
  );
  return {
    developerId: "", // resolved via project
    projectId: row.project_id,
    environment: row.environment as DeveloperAuthContext["environment"],
    apiKeyId: row.id,
    authType: "developer_api_key",
    scopes: z.array(z.string()).parse(row.scopes),
  };
}

export async function resolveDeveloperIdForProject(
  projectId: string,
  pool: Pool
): Promise<string | null> {
  const result = await pool.query(
    `SELECT developer_id FROM developer_projects WHERE id = $1 AND status = 'active'`,
    [projectId]
  );
  if (!result.rows[0]) return null;
  return result.rows[0].developer_id;
}
