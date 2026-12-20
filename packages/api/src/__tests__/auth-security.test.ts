import assert from "node:assert/strict";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from "../lib/auth-password.js";

async function main(): Promise<void> {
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
  } finally {
    if (originalKey === undefined) delete process.env.ERA_MFA_ENCRYPTION_KEY;
    else process.env.ERA_MFA_ENCRYPTION_KEY = originalKey;
  }
}

void main();
