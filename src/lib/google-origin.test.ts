import test from "node:test";
import assert from "node:assert/strict";
import { appOrigin, redirectUri } from "@/lib/google";

/**
 * Regression test for the "This site can't be reached" page after connecting
 * Google Calendar: behind a proxy (Render) the server only sees its internal
 * address, 0.0.0.0:10000, and used to send people back to it.
 */
const KEYS = ["NEXT_PUBLIC_APP_URL", "APP_URL", "GOOGLE_REDIRECT_URI"] as const;

function withEnv(values: Partial<Record<(typeof KEYS)[number], string>>, run: () => void) {
  const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  try { run(); } finally {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

const internal = (headers: Record<string, string> = {}) =>
  new Request("https://0.0.0.0:10000/api/integrations/google/callback?code=x", { headers });

test("a configured public address always wins over the internal one", () => {
  withEnv({ APP_URL: "https://folio-management-studio.onrender.com" }, () => {
    assert.equal(appOrigin(internal({ host: "0.0.0.0:10000" })), "https://folio-management-studio.onrender.com");
  });
  withEnv({ NEXT_PUBLIC_APP_URL: "https://folio.example.com/", APP_URL: "https://other.example.com" }, () => {
    assert.equal(appOrigin(internal()), "https://folio.example.com");
  });
});

test("without configuration, the forwarded host is used", () => {
  withEnv({}, () => {
    assert.equal(
      appOrigin(internal({ "x-forwarded-host": "folio.example.com", "x-forwarded-proto": "https", host: "0.0.0.0:10000" })),
      "https://folio.example.com",
    );
  });
});

test("the Host header is used unless it is the server's own wildcard address", () => {
  withEnv({}, () => {
    assert.equal(appOrigin(new Request("http://127.0.0.1:3000/x", { headers: { host: "localhost:3000" } })), "http://localhost:3000");
    assert.equal(appOrigin(internal({ host: "0.0.0.0:10000" })), "https://0.0.0.0:10000", "last resort is the request address");
  });
});

test("an unusable forwarded host is ignored", () => {
  withEnv({}, () => {
    assert.equal(
      appOrigin(new Request("http://localhost:3000/x", { headers: { "x-forwarded-host": "evil.example.com/path?x=1", host: "localhost:3000" } })),
      "http://localhost:3000",
    );
  });
});

test("the Google redirect address follows the public origin, and can be set by hand", () => {
  withEnv({ APP_URL: "https://folio.example.com" }, () => {
    assert.equal(redirectUri(internal()), "https://folio.example.com/api/integrations/google/callback");
  });
  withEnv({ APP_URL: "https://folio.example.com", GOOGLE_REDIRECT_URI: "https://custom.example.com/cb" }, () => {
    assert.equal(redirectUri(internal()), "https://custom.example.com/cb");
  });
});
