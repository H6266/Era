import { randomUUID } from "node:crypto";
import { Pool } from "pg";

const validRoles = new Set(["owner", "admin", "developer", "finance", "viewer"]);
const validEnvironments = new Set(["sandbox", "live"]);

function parseArguments(argv) {
  const values = new Map();
  let confirmedVerifiedEmail = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--confirm-verified-email") {
      confirmedVerifiedEmail = true;
      continue;
    }
    if (!["--merchant-id", "--verified-email", "--role", "--environment"].includes(argument)) {
      throw new Error(`Unknown option: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--") || values.has(argument)) {
      throw new Error(`A single value is required for ${argument}`);
    }
    values.set(argument, value);
    index += 1;
  }

  const merchantId = values.get("--merchant-id");
  const email = values.get("--verified-email")?.trim().toLowerCase();
  const role = values.get("--role");
  const environment = values.get("--environment");
  if (!merchantId || !email || !role || !environment || !confirmedVerifiedEmail) {
    throw new Error(
      "Required: --merchant-id, --verified-email, --role, --environment, and --confirm-verified-email"
    );
  }
  if (merchantId.length > 200 || /[\u0000-\u001f]/.test(merchantId)) {
    throw new Error("Merchant ID is invalid");
  }
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Verified email address is invalid");
  }
  if (!validRoles.has(role)) {
    throw new Error(`Role must be one of: ${[...validRoles].join(", ")}`);
  }
  if (!validEnvironments.has(environment)) {
    throw new Error("Environment must be sandbox or live");
  }
  return { merchantId, email, role, environment };
}

async function main() {
  const input = parseArguments(process.argv.slice(2));
  if (process.env.ERA_PORTAL_PROVISIONING_ENABLED !== "true") {
    throw new Error("Provisioning is disabled; explicitly set ERA_PORTAL_PROVISIONING_ENABLED=true");
  }
  const operatorEmail = process.env.ERA_PORTAL_PROVISIONED_BY?.trim().toLowerCase();
  if (!operatorEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(operatorEmail)) {
    throw new Error("ERA_PORTAL_PROVISIONED_BY must be the authorized operator's email address");
  }
  if (process.env.ERA_ENVIRONMENT !== input.environment) {
    throw new Error("The requested environment must exactly match ERA_ENVIRONMENT");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const merchant = await client.query(
      `SELECT id FROM merchants WHERE id = $1 AND status = 'active' FOR SHARE`,
      [input.merchantId]
    );
    if (!merchant.rowCount) {
      throw new Error("The specified merchant does not exist or is not active");
    }

    const existing = await client.query(
      `SELECT status, role FROM merchant_portal_memberships
       WHERE merchant_id = $1 AND LOWER(invited_email) = $2
       FOR UPDATE`,
      [input.merchantId, input.email]
    );
    if (existing.rowCount) {
      throw new Error("A membership already exists for this merchant and email; no changes were made");
    }

    await client.query(
      `INSERT INTO merchant_portal_memberships
         (id, user_id, merchant_id, invited_email, role, status)
       VALUES ($1, NULL, $2, $3, $4, 'active')`,
      [randomUUID(), input.merchantId, input.email, input.role]
    );
    await client.query(
      `UPDATE portal_signup_requests
       SET status = 'approved', updated_at = NOW()
       WHERE LOWER(email) = $1 AND status = 'pending'`,
      [input.email]
    );
    await client.query(
      `INSERT INTO portal_membership_provisioning_audit
         (id, actor_email, merchant_id, invited_email, role, environment)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        randomUUID(),
        operatorEmail,
        input.merchantId,
        input.email,
        input.role,
        input.environment,
      ]
    );
    await client.query("COMMIT");
    console.log(`Provisioned ${input.role} membership for merchant ${input.merchantId}; audit recorded.`);
  } catch (error) {
    await client.query("ROLLBACK");
    if (error?.code === "23505") {
      throw new Error("A membership already exists for this merchant and email; no changes were made");
    }
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Membership provisioning failed");
  process.exitCode = 1;
}
