import test from "node:test";
import assert from "node:assert/strict";
import { openSecret, sealSecret, vaultStatus, VaultUnavailableError } from "@/lib/secret-vault";
import { fakeKeys } from "@/lib/test-support/fake-keys";

const A = "a".repeat(8) + "-first-server-secret-0123456789";
const B = "b".repeat(8) + "-second-server-secret-987654321";
const CTX = "user-1:google";
const KEY = fakeKeys.google();

function withEnv<T>(env: Record<string, string | undefined>, run: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const name of Object.keys(env)) saved[name] = process.env[name];
  try {
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    return run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}
const base = { FOLIO_ENCRYPTION_KEY: A, TOKEN_ENCRYPTION_KEY: undefined, FOLIO_ENCRYPTION_KEY_PREVIOUS: undefined };

test("a sealed key opens again and never contains the key itself", () => {
  withEnv(base, () => {
    const sealed = sealSecret(KEY, CTX);
    assert.ok(sealed.startsWith("v2."));
    assert.ok(!sealed.includes(KEY) && !sealed.includes(KEY.slice(0, 12)));
    assert.deepEqual(openSecret(sealed, CTX), { value: KEY, needsResealing: false });
  });
});

test("sealing the same key twice gives different results (fresh salt and IV)", () => {
  withEnv(base, () => {
    assert.notEqual(sealSecret(KEY, CTX), sealSecret(KEY, CTX));
  });
});

test("a sealed key refuses to open for another account or provider", () => {
  withEnv(base, () => {
    const sealed = sealSecret(KEY, CTX);
    assert.equal(openSecret(sealed, "user-2:google"), null);
    assert.equal(openSecret(sealed, "user-1:openai"), null);
  });
});

test("a damaged value never opens", () => {
  withEnv(base, () => {
    const sealed = sealSecret(KEY, CTX);
    const parts = sealed.split(".");
    for (let index = 2; index < parts.length; index += 1) {
      const copy = [...parts];
      copy[index] = (copy[index][0] === "A" ? "B" : "A") + copy[index].slice(1);
      assert.equal(openSecret(copy.join("."), CTX), null, `part ${index}`);
    }
    assert.equal(openSecret("v1.x.y.z", CTX), null);
    assert.equal(openSecret("", CTX), null);
    assert.equal(openSecret(null, CTX), null);
  });
});

test("a different server secret cannot open it, and the old one can when it is listed as previous", () => {
  const sealed = withEnv(base, () => sealSecret(KEY, CTX));
  withEnv({ ...base, FOLIO_ENCRYPTION_KEY: B }, () => assert.equal(openSecret(sealed, CTX), null));
  withEnv({ ...base, FOLIO_ENCRYPTION_KEY: B, FOLIO_ENCRYPTION_KEY_PREVIOUS: A }, () => {
    const opened = openSecret(sealed, CTX);
    assert.equal(opened?.value, KEY);
    assert.equal(opened?.needsResealing, true);
    const resealed = sealSecret(opened!.value, CTX);
    assert.deepEqual(openSecret(resealed, CTX), { value: KEY, needsResealing: false });
  });
});

test("production without an encryption secret refuses to store anything", () => {
  withEnv({ FOLIO_ENCRYPTION_KEY: undefined, TOKEN_ENCRYPTION_KEY: undefined, FOLIO_ENCRYPTION_KEY_PREVIOUS: undefined, NODE_ENV: "production" }, () => {
    const status = vaultStatus();
    assert.equal(status.ready, false);
    assert.throws(() => sealSecret(KEY, CTX), VaultUnavailableError);
  });
});

test("a secret that is too short is not used", () => {
  withEnv({ ...base, FOLIO_ENCRYPTION_KEY: "short", NODE_ENV: "production" }, () => {
    assert.equal(vaultStatus().ready, false);
  });
});
