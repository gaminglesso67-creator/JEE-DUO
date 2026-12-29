/**
 * Multi-key Gemini API key pool with automatic rate-limit / quota failover.
 * Supports up to 4 (or more) environment keys:
 *   GEMINI_API_KEY, GEMINI_API_KEY_1, GEMINI_API_KEY_2, GEMINI_API_KEY_3, GEMINI_API_KEY_4
 *   (and optional comma-separated GEMINI_API_KEYS).
 *
 * Keys are NEVER hardcoded in source code and NEVER logged or returned to clients.
 */

const keyCooldownUntil = new Map<string, number>();
let roundRobinCursor = 0;

const RATE_LIMIT_COOLDOWN_MS = 60_000;

export function getGeminiApiKeys(): string[] {
  const candidates: string[] = [];

  const singleVars = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_1,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_4,
  ];

  for (const raw of singleVars) {
    const trimmed = raw?.trim();
    if (trimmed) candidates.push(trimmed);
  }

  const listRaw = process.env.GEMINI_API_KEYS?.trim();
  if (listRaw) {
    for (const part of listRaw.split(",")) {
      const trimmed = part.trim();
      if (trimmed) candidates.push(trimmed);
    }
  }

  return Array.from(new Set(candidates));
}

export function getConfiguredGeminiKeyCount(): number {
  return getGeminiApiKeys().length;
}

function isQuotaOrRateLimitError(status: number, bodyText: string): boolean {
  if (status === 429 || status === 503) return true;
  if (
    status === 403 &&
    /quota|rate.?limit|resource_exhausted|exceeded/i.test(bodyText)
  ) {
    return true;
  }
  return /RESOURCE_EXHAUSTED|RATE_LIMIT|QUOTA/i.test(bodyText);
}

/**
 * Calls the Gemini generateContent REST API, automatically rotating to the next
 * configured API key if the current key hits a rate limit (429) or quota error.
 */
export async function callGeminiWithFailover(params: {
  prompt: string;
  model?: string;
  temperature?: number;
  responseMimeType?: string;
}): Promise<{
  ok: boolean;
  text: string | null;
  usedKeySlot: number | null;
  attempts: number;
  error?: string;
}> {
  const keys = getGeminiApiKeys();
  if (keys.length === 0) {
    return {
      ok: false,
      text: null,
      usedKeySlot: null,
      attempts: 0,
      error: "No GEMINI_API_KEY configured.",
    };
  }

  const model = params.model ?? "gemini-2.5-flash";
  const now = Date.now();

  // Order keys starting at round-robin cursor, preferring keys not in cooldown
  const indexed = keys.map((key, idx) => ({
    key,
    slot: idx + 1,
    inCooldown: (keyCooldownUntil.get(key) ?? 0) > now,
  }));

  const rotated = [
    ...indexed.slice(roundRobinCursor % indexed.length),
    ...indexed.slice(0, roundRobinCursor % indexed.length),
  ];
  const ordered = [
    ...rotated.filter((k) => !k.inCooldown),
    ...rotated.filter((k) => k.inCooldown),
  ];

  let attempts = 0;
  let lastError = "All configured Gemini API keys failed.";

  for (const entry of ordered) {
    attempts += 1;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(entry.key)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: params.prompt }] }],
          generationConfig: {
            temperature: params.temperature ?? 0.3,
            ...(params.responseMimeType
              ? { responseMimeType: params.responseMimeType }
              : {}),
          },
        }),
      });

      const bodyText = await res.text();
      if (!res.ok) {
        if (isQuotaOrRateLimitError(res.status, bodyText)) {
          keyCooldownUntil.set(entry.key, Date.now() + RATE_LIMIT_COOLDOWN_MS);
          lastError = `Key slot #${entry.slot} hit quota/rate limit (HTTP ${res.status}); rotated to next key.`;
          continue;
        }
        lastError = `Key slot #${entry.slot} returned HTTP ${res.status}.`;
        continue;
      }

      const json = JSON.parse(bodyText) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const text =
        json.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? "")
          .join("") ?? null;

      if (text) {
        roundRobinCursor = (entry.slot) % keys.length;
        return {
          ok: true,
          text,
          usedKeySlot: entry.slot,
          attempts,
        };
      }

      lastError = `Key slot #${entry.slot} returned an empty response.`;
    } catch (err) {
      lastError =
        err instanceof Error
          ? `Key slot #${entry.slot} network error: ${err.message}`
          : `Key slot #${entry.slot} network error.`;
    }
  }

  return {
    ok: false,
    text: null,
    usedKeySlot: null,
    attempts,
    error: lastError,
  };
}

/**
 * Sends a PDF (base64) or raw text directly to Gemini 2.5 Flash using the 4-key failover pool.
 * Handles scanned PDFs, complex LaTeX equations, and irregular table layouts natively.
 */
export async function callGeminiPdfWithFailover(params: {
  prompt: string;
  pdfBase64?: string;
  mimeType?: string;
  model?: string;
}): Promise<{
  ok: boolean;
  text: string | null;
  usedKeySlot: number | null;
  attempts: number;
  error?: string;
}> {
  const keys = getGeminiApiKeys();
  if (keys.length === 0) {
    return {
      ok: false,
      text: null,
      usedKeySlot: null,
      attempts: 0,
      error: "No GEMINI_API_KEY configured.",
    };
  }

  const model = params.model ?? "gemini-2.5-flash";
  const now = Date.now();
  const indexed = keys.map((key, idx) => ({
    key,
    slot: idx + 1,
    inCooldown: (keyCooldownUntil.get(key) ?? 0) > now,
  }));
  const rotated = [
    ...indexed.slice(roundRobinCursor % indexed.length),
    ...indexed.slice(0, roundRobinCursor % indexed.length),
  ];
  const ordered = [
    ...rotated.filter((k) => !k.inCooldown),
    ...rotated.filter((k) => k.inCooldown),
  ];

  const parts: Array<Record<string, unknown>> = [];
  if (params.pdfBase64) {
    parts.push({
      inlineData: {
        mimeType: params.mimeType ?? "application/pdf",
        data: params.pdfBase64,
      },
    });
  }
  parts.push({ text: params.prompt });

  let attempts = 0;
  let lastError = "All configured Gemini API keys failed.";

  for (const entry of ordered) {
    attempts += 1;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(entry.key)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        }),
      });

      const bodyText = await res.text();
      if (!res.ok) {
        if (isQuotaOrRateLimitError(res.status, bodyText)) {
          keyCooldownUntil.set(entry.key, Date.now() + RATE_LIMIT_COOLDOWN_MS);
          lastError = `Key slot #${entry.slot} hit quota/rate limit (HTTP ${res.status}); rotated to next key.`;
          continue;
        }
        lastError = `Key slot #${entry.slot} returned HTTP ${res.status}: ${bodyText.slice(0, 180)}`;
        continue;
      }

      const json = JSON.parse(bodyText) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const text =
        json.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? "")
          .join("") ?? null;

      if (text) {
        roundRobinCursor = entry.slot % keys.length;
        return {
          ok: true,
          text,
          usedKeySlot: entry.slot,
          attempts,
        };
      }
      lastError = `Key slot #${entry.slot} returned an empty response.`;
    } catch (err) {
      lastError =
        err instanceof Error
          ? `Key slot #${entry.slot} network error: ${err.message}`
          : `Key slot #${entry.slot} network error.`;
    }
  }

  return {
    ok: false,
    text: null,
    usedKeySlot: null,
    attempts,
    error: lastError,
  };
}
