import assert from "node:assert/strict";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from "../lib/auth-password.js";
import { portalCsrfToken, validPortalCsrf } from "../lib/auth.js";
import {
  DeveloperApiKeyCreateSchema,
  DeveloperProjectCreateSchema,
  ProjectEnvironmentCreateSchema,
} from "../lib/developer-platform.js";
import {
  CheckoutSessionCreateSchema,
  InvoiceItemCreateSchema,
} from "../lib/missing-modules.js";
import { getRegistrationPolicySettings } from "../lib/registration-policy.js";

async function main(): Promise<void> {
  const legacyProject = DeveloperProjectCreateSchema.safeParse({ name: "Payments project" });
  assert.equal(legacyProject.success, true);
  if (legacyProject.success) {
    assert.equal(legacyProject.data.environmentPreference, "sandbox");
    assert.equal(legacyProject.data.rateLimitPerMinute, 100);
  }
  assert.equal(
    DeveloperProjectCreateSchema.safeParse({
      name: "Payments project",
      environmentPreference: "sandbox",
      rateLimitPerMinute: 60,
    }).success,
    true
  );
  const legacyEnvironment = ProjectEnvironmentCreateSchema.safeParse({ environment: "sandbox" });
  assert.equal(legacyEnvironment.success, true);
  if (legacyEnvironment.success) assert.equal(legacyEnvironment.data.rateLimitPerMinute, 100);
  assert.equal(
    DeveloperApiKeyCreateSchema.safeParse({
      environment: "sandbox",
      name: "Read payments",
    }).success,
    true
  );
  assert.equal(
    DeveloperApiKeyCreateSchema.safeParse({
      environment: "sandbox",
      name: "Read payments",
      scopes: ["payments:read"],
    }).success,
    true
  );
  const legacyCheckout = CheckoutSessionCreateSchema.safeParse({
    amount: 1000,
    currency: "GHS",
  });
  assert.equal(legacyCheckout.success, true);
  if (legacyCheckout.success) {
    assert.deepEqual(legacyCheckout.data.paymentMethodTypes, ["card", "mobile_money"]);
    assert.equal(legacyCheckout.data.expiresInSeconds, 86400);
  }
  assert.equal(
    CheckoutSessionCreateSchema.safeParse({
      amount: 1000,
      currency: "GHS",
      paymentMethodTypes: ["mobile_money"],
      expiresInSeconds: 3600,
    }).success,
    true
  );
  const legacyInvoiceItem = InvoiceItemCreateSchema.safeParse({
    description: "Service",
    unitAmount: 1000,
    currency: "GHS",
  });
  assert.equal(legacyInvoiceItem.success, true);
  if (legacyInvoiceItem.success) assert.equal(legacyInvoiceItem.data.quantity, 1);
  assert.equal(
    InvoiceItemCreateSchema.safeParse({
      description: "Service",
      quantity: 3,
      unitAmount: 1000,
      currency: "GHS",
    }).success,
    true
  );
  console.log("PASS: legacy API defaults remain compatible and explicit configuration is accepted");

  const originalNodeEnv = process.env.NODE_ENV;
  const csrfSecret = "csrf-session-secret-that-is-long-enough";
  const sessionToken = "onboarding-session-token";
  const portalOrigin = "https://portal.example.test";
  const csrfToken = portalCsrfToken(sessionToken, csrfSecret);
  const proxiedRequest = {
    headers: {
      origin: "https://localhost:5173",
      host: "localhost:5173",
      "x-forwarded-host": "portal.example.test",
      "x-forwarded-proto": "https",
      "x-csrf-token": csrfToken,
    },
  };
  try {
    process.env.NODE_ENV = "development";
    assert.equal(validPortalCsrf(proxiedRequest, sessionToken, {
      portalOrigin,
      sessionSecret: csrfSecret,
    }), true);
    assert.equal(validPortalCsrf({
      ...proxiedRequest,
      headers: {
        ...proxiedRequest.headers,
        "x-forwarded-host": "attacker.example",
      },
    }, sessionToken, {
      portalOrigin,
      sessionSecret: csrfSecret,
    }), false);
    process.env.NODE_ENV = "production";
    assert.equal(validPortalCsrf(proxiedRequest, sessionToken, {
      portalOrigin,
      sessionSecret: csrfSecret,
    }), false);
    console.log("PASS: CSRF validation accepts the configured development proxy origin only");
  } finally {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }

  const originalKey = process.env.ERA_MFA_ENCRYPTION_KEY;
  process.env.ERA_MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  try {
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret);
    assert.notEqual(encrypted, secret);
    assert.equal(decryptTotpSecret(encrypted), secret);
    assert.equal(verifyTotpCode(secret, generateTotpCode(secret)), true);

    const [version, iv, tag, ciphertext] = encrypted.split(".");
    const tampered = `${version}.${iv}.${tag}.${Buffer.from(
      [...Buffer.from(ciphertext, "base64")].map((byte) => byte ^ 1)
    ).toString("base64")}`;
    assert.throws(() => decryptTotpSecret(tampered));
    process.env.ERA_MFA_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
    assert.throws(() => decryptTotpSecret(encrypted));
    delete process.env.ERA_MFA_ENCRYPTION_KEY;
    assert.throws(() => encryptTotpSecret(secret), /must be configured/);
    console.log("PASS: TOTP secret encryption, authentication, and key requirements");

    assert.deepEqual(
      getRegistrationPolicySettings({
        NODE_ENV: "development",
        ERA_TERMS_URL: "https://era.example.test/terms",
        ERA_TERMS_VERSION: "terms-v1",
        ERA_PRIVACY_URL: "https://era.example.test/privacy",
        ERA_PRIVACY_VERSION: "privacy-v1",
      }),
      {
        mode: "configured",
        termsPolicyVersion: "terms-v1",
        privacyPolicyVersion: "privacy-v1",
      }
    );
    assert.equal(
      getRegistrationPolicySettings({
        NODE_ENV: "development",
        ERA_ALLOW_UNCONFIGURED_POLICIES: "true",
      }).mode,
      "test"
    );
    assert.equal(
      getRegistrationPolicySettings({
        NODE_ENV: "production",
        ERA_ALLOW_UNCONFIGURED_POLICIES: "true",
      }).mode,
      "unavailable"
    );
    assert.equal(
      getRegistrationPolicySettings({
        NODE_ENV: "development",
        ERA_ALLOW_UNCONFIGURED_POLICIES: "true",
        ERA_TERMS_VERSION: "partial",
      }).mode,
      "unavailable"
    );
    console.log("PASS: registration policy config and test-mode production guard");
  } finally {
    if (originalKey === undefined) delete process.env.ERA_MFA_ENCRYPTION_KEY;
    else process.env.ERA_MFA_ENCRYPTION_KEY = originalKey;
  }
}

void main();
