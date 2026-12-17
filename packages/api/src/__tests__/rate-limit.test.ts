import assert from "node:assert";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { app, close } from "../index.js";

async function main() {
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/payments/initiate`;
    const apiKey = randomUUID();
    const request = () => fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({}),
    });

    const first = await request();
    assert.equal(first.status, 401);
    assert.equal(first.headers.get("ratelimit-limit"), "1");
    await first.arrayBuffer();

    const second = await request();
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, "rate_limit_exceeded");
    assert.equal(second.headers.get("retry-after"), "60");

    const loginStartUrl = url.replace("/payments/initiate", "/auth/oidc/custom/start");
    const firstLoginStart = await fetch(loginStartUrl);
    assert.equal(firstLoginStart.status, 503);
    await firstLoginStart.arrayBuffer();
    const limitedLoginStart = await fetch(loginStartUrl);
    assert.equal(limitedLoginStart.status, 429);
    assert.equal((await limitedLoginStart.json()).error, "rate_limit_exceeded");

    const accessRequestUrl = `${loginStartUrl}?intent=signup`;
    const firstAccessRequest = await fetch(accessRequestUrl);
    assert.equal(firstAccessRequest.status, 503);
    await firstAccessRequest.arrayBuffer();
    const limitedAccessRequest = await fetch(accessRequestUrl);
    assert.equal(limitedAccessRequest.status, 429);
    assert.equal((await limitedAccessRequest.json()).error, "rate_limit_exceeded");

    console.log("PASS: API-key, login, and access-request rate limits");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await close();
  }
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
