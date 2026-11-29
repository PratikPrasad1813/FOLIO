/**
 * Folio AI no longer counts or limits usage: people bring their own provider
 * key, so any quota is between them and their provider.
 *
 * Desktop apps installed before V1.5 still read a `usage` object (and a
 * `reservation`) in some responses. To keep those apps working, the server
 * keeps answering with the fixed "nothing used, nothing limited" values below.
 * Nothing is stored, counted or enforced, and V1.5 screens never show them.
 */
export interface LegacyUsage {
  plan: "free";
  modelId: string;
  usageDate: string;
  usedPercent: 0;
  limitReached: false;
  resetAt: string;
}

export function legacyUsage(now = new Date()): LegacyUsage {
  const date = now.toISOString().slice(0, 10);
  return {
    plan: "free",
    modelId: "user-provided",
    usageDate: date,
    usedPercent: 0,
    limitReached: false,
    resetAt: new Date(new Date(`${date}T00:00:00.000Z`).getTime() + 86_400_000).toISOString(),
  };
}

export function legacyReservation(generationId: string, id: string, now = new Date()) {
  return {
    id,
    generationId,
    usageDate: now.toISOString().slice(0, 10),
    expiresAt: new Date(now.getTime() + 600_000).toISOString(),
  };
}
