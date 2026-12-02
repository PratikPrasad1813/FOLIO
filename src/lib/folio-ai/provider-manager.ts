"use client";

import type { AIProvider } from "@/lib/folio-ai/provider";
import { BYOKProvider, MissingKeyError, fetchAIKeyStatus } from "@/lib/folio-ai/byok-provider";

declare global {
  interface Window {
    __FOLIO_AI_TEST_PROVIDER__?: AIProvider;
  }
}

let provider: AIProvider | null = null;
let providerReady = false;

function testProvider(): AIProvider | null {
  if (typeof window !== "undefined" && process.env.NODE_ENV !== "production" && window.__FOLIO_AI_TEST_PROVIDER__) {
    return window.__FOLIO_AI_TEST_PROVIDER__;
  }
  return null;
}

/**
 * Looks up the saved AI key (moving one out of this browser's old storage first, if
 * there is one) and builds the provider the chat talks through. Throws
 * MissingKeyError when no key is saved yet.
 */
export async function connectAIProvider(): Promise<AIProvider> {
  const override = testProvider();
  if (override) return override;
  const status = await fetchAIKeyStatus();
  if (!status.vaultReady) throw new Error(status.vaultMessage || "Folio’s server cannot store AI keys right now.");
  if (!status.active) throw new MissingKeyError();
  provider = new BYOKProvider({ provider: status.active.provider, model: status.active.model });
  return provider;
}

/** The provider from the last successful connection. Throws MissingKeyError if there is none yet. */
export function getAIProvider(): AIProvider {
  const override = testProvider();
  if (override) return override;
  if (!provider) throw new MissingKeyError();
  return provider;
}

export function getAIProviderState(): { provider: AIProvider | null; ready: boolean } {
  const override = testProvider();
  if (override) return { provider: override, ready: providerReady };
  return { provider, ready: providerReady };
}

export function markAIProviderReady(ready: boolean) {
  providerReady = ready;
}

/** Clears the cached provider so the next connection picks up new AI Settings. */
export function resetAIProvider(): void {
  provider = null;
  providerReady = false;
}

export async function unloadAIProvider(): Promise<void> {
  if (!provider) return;
  const current = provider;
  await current.unload();
  if (provider === current) provider = null;
  providerReady = false;
}
