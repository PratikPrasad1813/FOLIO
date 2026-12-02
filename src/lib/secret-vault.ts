import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

/**
 * The vault for people's own AI keys.
 *
 * Every key is sealed with AES-256-GCM before it reaches the database and is only
 * ever opened on the server, for the moment a request to the AI provider is made.
 *
 *  - A fresh random salt gives every saved key its own encryption key (HKDF-SHA-256,
 *    derived from the server's FOLIO_ENCRYPTION_KEY), and a fresh random IV every time.
 *  - The account and provider are bound into the seal ("additional authenticated data"),
 *    so a stored value copied to another account or provider simply refuses to open.
 *  - A short key id says which server secret sealed it. To change the server secret,
 *    move the old one to FOLIO_ENCRYPTION_KEY_PREVIOUS: saved keys keep working and are
 *    re-sealed with the new secret the next time they are used.
 *
 * Sealed format:  v2.<keyId>.<salt>.<iv>.<tag>.<ciphertext>   (base64url parts)
 */

const VERSION = "v2";
const INFO = "folio.ai-key.v2";
const MIN_SECRET_LENGTH = 16;

export class VaultUnavailableError extends Error {
  readonly code = "vault_unavailable";
  constructor(message: string) {
    super(message);
    this.name = "VaultUnavailableError";
  }
}

interface Secret { id: string; material: string }

function secretId(material: string): string {
  return createHash("sha256").update(`folio-vault-id:${material}`).digest("base64url").slice(0, 8);
}

/** The newest server secret first, then any older ones that may still have sealed keys. */
function secrets(): Secret[] {
  const found: string[] = [];
  const current = process.env.FOLIO_ENCRYPTION_KEY ?? process.env.TOKEN_ENCRYPTION_KEY;
  if (current && current.length >= MIN_SECRET_LENGTH) found.push(current);
  else if (process.env.NODE_ENV !== "production") {
    // Local development only: a stable key derived from this machine's database address,
    // so a missing .env.local does not stop the feature from working while you try it out.
    found.push(`${process.env.DATABASE_URL ?? "folio-local"}::folio-ai-key-dev`);
  }
  for (const previous of (process.env.FOLIO_ENCRYPTION_KEY_PREVIOUS ?? "").split(",")) {
    const value = previous.trim();
    if (value.length >= MIN_SECRET_LENGTH && !found.includes(value)) found.push(value);
  }
  return found.map(material => ({ id: secretId(material), material }));
}

/** Whether keys can be stored on this server, and if not, what the owner needs to do. */
export function vaultStatus(): { ready: true } | { ready: false; message: string } {
  if (secrets().length) return { ready: true };
  return {
    ready: false,
    message: "Folio’s server has no encryption key set, so it cannot store AI keys safely. The person who runs this Folio needs to set FOLIO_ENCRYPTION_KEY (a random secret of 32 or more characters) and restart it.",
  };
}

function aad(context: string): Buffer {
  return Buffer.from(`folio-ai-key|${VERSION}|${context}`, "utf8");
}

function dataKey(material: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", material, salt, INFO, 32));
}

/** Seals `plaintext` for `context` (for example `${userId}:${provider}`). */
export function sealSecret(plaintext: string, context: string): string {
  const [current] = secrets();
  if (!current) throw new VaultUnavailableError((vaultStatus() as { message: string }).message);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dataKey(current.material, salt), iv);
  cipher.setAAD(aad(context));
  const sealed = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, current.id, salt.toString("base64url"), iv.toString("base64url"), tag.toString("base64url"), sealed.toString("base64url")].join(".");
}

export interface OpenedSecret {
  value: string;
  /** True when an older server secret sealed it: store it again with `sealSecret`. */
  needsResealing: boolean;
}

/** Opens a sealed value, or returns null when it cannot be read (wrong secret, other account, damaged). */
export function openSecret(payload: string | null | undefined, context: string): OpenedSecret | null {
  if (!payload) return null;
  const parts = payload.split(".");
  if (parts.length !== 6 || parts[0] !== VERSION) return null;
  const [, id, salt, iv, tag, sealed] = parts;
  const available = secrets();
  const match = available.find(secret => secret.id === id);
  if (!match) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", dataKey(match.material, Buffer.from(salt, "base64url")), Buffer.from(iv, "base64url"));
    decipher.setAAD(aad(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const value = Buffer.concat([decipher.update(Buffer.from(sealed, "base64url")), decipher.final()]).toString("utf8");
    return { value, needsResealing: match.id !== available[0].id };
  } catch {
    return null;
  }
}
