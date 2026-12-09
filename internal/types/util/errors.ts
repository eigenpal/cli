export interface ErrorMessageOptions {
  /** Returned for non-Error values. Without it, non-Error values are stringified. */
  fallback?: string;
}

/** Message of an unknown caught value. */
export function errorMessage(error: unknown, options: ErrorMessageOptions = {}): string {
  if (error instanceof Error) return error.message;
  return options.fallback ?? String(error);
}
