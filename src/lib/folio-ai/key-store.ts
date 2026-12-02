/**
 * Saved AI keys (server side only).
 *
 * A key is sealed with the vault (AES-256-GCM, bound to the account and provider)
 * before it is written, and is opened only inside `loadAIKey`, for the moment a
 * request to the provider is made. Nothing here ever returns a saved key to the
 * browser: callers get the last four characters and nothing else.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureSchema } from "@/db/migrate";
import { authRateLimits, folioAiKeys } from "@/db/schema";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { cleanApiKey, apiKeyProblem, cleanModelId } from "@/lib/folio-ai/key-rules";
import { BYOK_PROVIDERS, type BYOKProviderId } from "@/lib/folio-ai/provider-catalog";
import type { BYOKConfig } from "@/lib/folio-ai/byok-service";
import { openSecret, sealSecret, vaultStatus, VaultUnavailableError } from "@/lib/secret-vault";

export interface SavedKeySummary {
  provider: BYOKProviderId;
  last4: string;
  model: string;
  active: boolean;
  updatedAt: string;
}

export interface KeyStatus {
  vaultReady: boolean;
  /** Plain-English explanation for the person who runs the server, when `vaultReady` is false. */
  vaultMessage: string | null;
  active: { provider: BYOKProviderId; model: string; last4: string } | null;
  keys: SavedKeySummary[];
}

const LOCK_SALT = 71_077;

function contextFor(userId: string, provider: BYOKProviderId): string {
  return `${userId}:${provider}`;
}

function summarize(row: typeof folioAiKeys.$inferSelect): SavedKeySummary {
  return {
    provider: row.provider as BYOKProviderId,
    last4: row.last4,
    model: row.model || BYOK_PROVIDERS[row.provider as BYOKProviderId].defaultModel,
    active: row.active,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getKeyStatus(userId: string): Promise<KeyStatus> {
  const vault = vaultStatus();
  if (!vault.ready) return { vaultReady: false, vaultMessage: vault.message, active: null, keys: [] };
  await ensureSchema();
  const rows = await db.select().from(folioAiKeys).where(eq(folioAiKeys.userId, userId)).orderBy(desc(folioAiKeys.updatedAt));
  const keys = rows.map(summarize);
  const active = keys.find(key => key.active) ?? null;
  return {
    vaultReady: true,
    vaultMessage: null,
    active: active ? { provider: active.provider, model: active.model, last4: active.last4 } : null,
    keys,
  };
}

export interface SaveKeyInput {
  provider: BYOKProviderId;
  /** The new key. Leave out to keep the saved key and only change the model or the active provider. */
  apiKey?: string;
  model?: string;
  makeActive?: boolean;
}

export async function saveAIKey(userId: string, input: SaveKeyInput): Promise<void> {
  const vault = vaultStatus();
  if (!vault.ready) throw new AIRequestError(vault.message, 503, "vault_unavailable");
  await ensureSchema();
  const meta = BYOK_PROVIDERS[input.provider];
  const model = cleanModelId(input.model, meta.defaultModel);
  const newKey = input.apiKey === undefined ? null : cleanApiKey(input.apiKey);
  if (newKey !== null) {
    const problem = apiKeyProblem(input.provider, newKey);
    if (problem) throw new AIRequestError(problem, 400, "invalid_api_key");
  }
  const makeActive = input.makeActive !== false;

  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, ${LOCK_SALT}))`);
    const [existing] = await tx
      .select()
      .from(folioAiKeys)
      .where(and(eq(folioAiKeys.userId, userId), eq(folioAiKeys.provider, input.provider)))
      .for("update")
      .limit(1);
    if (!existing && newKey === null) {
      throw new AIRequestError("Paste your API key first.", 400, "api_key_required");
    }
    if (makeActive) {
      await tx.update(folioAiKeys).set({ active: false }).where(and(eq(folioAiKeys.userId, userId), ne(folioAiKeys.provider, input.provider)));
    }
    const now = new Date();
    if (newKey !== null) {
      const values = {
        secretEnc: sealSecret(newKey, contextFor(userId, input.provider)),
        last4: newKey.slice(-4),
        model,
        updatedAt: now,
      };
      if (existing) {
        await tx.update(folioAiKeys).set({ ...values, ...(makeActive ? { active: true } : {}) }).where(eq(folioAiKeys.id, existing.id));
      } else {
        const hasActive = (await tx.select({ id: folioAiKeys.id }).from(folioAiKeys).where(and(eq(folioAiKeys.userId, userId), eq(folioAiKeys.active, true))).limit(1)).length > 0;
        await tx.insert(folioAiKeys).values({ userId, provider: input.provider, ...values, active: makeActive || !hasActive });
      }
    } else if (existing) {
      await tx.update(folioAiKeys).set({ model, updatedAt: now, ...(makeActive ? { active: true } : {}) }).where(eq(folioAiKeys.id, existing.id));
    }
  });
}

export async function deleteAIKey(userId: string, provider: BYOKProviderId): Promise<void> {
  await ensureSchema();
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, ${LOCK_SALT}))`);
    const [removed] = await tx
      .delete(folioAiKeys)
      .where(and(eq(folioAiKeys.userId, userId), eq(folioAiKeys.provider, provider)))
      .returning({ active: folioAiKeys.active });
    if (removed?.active) {
      // The key in use was removed: hand over to the most recently saved one that is left.
      const [next] = await tx.select({ id: folioAiKeys.id }).from(folioAiKeys).where(eq(folioAiKeys.userId, userId)).orderBy(desc(folioAiKeys.updatedAt)).limit(1);
      if (next) await tx.update(folioAiKeys).set({ active: true }).where(eq(folioAiKeys.id, next.id));
    }
  });
}

/**
 * Opens a saved key for use. With no `provider`, the active one is used.
 * Returns null when nothing is saved; throws a plain-English error when a key is
 * saved but cannot be read (the server's encryption secret was changed).
 */
export async function loadAIKey(userId: string, provider?: BYOKProviderId): Promise<BYOKConfig | null> {
  const vault = vaultStatus();
  if (!vault.ready) throw new AIRequestError(vault.message, 503, "vault_unavailable");
  await ensureSchema();
  const [row] = await db
    .select()
    .from(folioAiKeys)
    .where(provider ? and(eq(folioAiKeys.userId, userId), eq(folioAiKeys.provider, provider)) : and(eq(folioAiKeys.userId, userId), eq(folioAiKeys.active, true)))
    .limit(1);
  if (!row) return null;
  const rowProvider = row.provider as BYOKProviderId;
  const opened = openSecret(row.secretEnc, contextFor(userId, rowProvider));
  if (!opened) {
    throw new AIRequestError(
      "Folio can no longer read your saved AI key, because this server’s encryption secret was changed. Open AI Settings and paste your key again.",
      409,
      "key_unreadable",
    );
  }
  if (opened.needsResealing) {
    // The server's secret was rotated: seal the key again with the new one.
    try {
      await db.update(folioAiKeys).set({ secretEnc: sealSecret(opened.value, contextFor(userId, rowProvider)) }).where(eq(folioAiKeys.id, row.id));
    } catch (error) {
      if (!(error instanceof VaultUnavailableError)) console.error("[folio-ai] could not re-seal a saved key:", error instanceof Error ? error.message : error);
    }
  }
  return { provider: rowProvider, apiKey: opened.value, model: row.model || BYOK_PROVIDERS[rowProvider].defaultModel };
}

/**
 * A small shared allowance for the key screens, so one account cannot hammer them
 * (each test and model-list call spends a real request on the person's own key).
 */
export async function allowKeyAction(userId: string, scope: string, max: number, windowMs = 60_000): Promise<boolean> {
  await ensureSchema();
  const key = createHash("sha256").update(`ai-keys:${scope}:${userId}`).digest("hex");
  const resetAt = new Date(Date.now() + windowMs);
  const [row] = await db
    .insert(authRateLimits)
    .values({ key, count: 1, resetAt })
    .onConflictDoUpdate({
      target: authRateLimits.key,
      set: {
        count: sql`case when ${authRateLimits.resetAt} < now() then 1 else ${authRateLimits.count} + 1 end`,
        resetAt: sql`case when ${authRateLimits.resetAt} < now() then ${resetAt} else ${authRateLimits.resetAt} end`,
      },
    })
    .returning({ count: authRateLimits.count });
  return row.count <= max;
}
