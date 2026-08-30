import "server-only";

export class ProviderError extends Error {
  constructor(
    public readonly code: string,
    public readonly retriable: boolean,
  ) {
    super(code);
    this.name = "ProviderError";
  }
}

const transientStatusCodes = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export function isRetriableStatus(status: number) {
  return transientStatusCodes.has(status);
}

/**
 * Retries only transient provider failures. It deliberately does not log error
 * bodies: those may contain prompts, OCR, or credential-adjacent information.
 */
export async function retryProvider<T>(operation: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!(error instanceof ProviderError) || !error.retriable || attempt === attempts - 1) throw error;
      const cappedDelay = Math.min(2_000, 200 * 2 ** attempt);
      const jitteredDelay = Math.round(cappedDelay * (0.75 + Math.random() * 0.5));
      await new Promise((resolve) => setTimeout(resolve, jitteredDelay));
    }
  }
  throw lastError;
}
