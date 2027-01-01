const MARKER = '[redacted]';

/** Removes known secret values from text that leaves the bridge. */
export class Redactor {
  readonly #pattern: RegExp | undefined;
  /** In bytes, the longest form of any secret. */
  readonly longest: number;

  constructor(secrets: readonly string[]) {
    const forms = new Set(
      secrets.filter((secret) => secret !== '').flatMap(formsOf),
    );
    // Longest first, or a secret that begins with another stays half visible.
    const ordered = [...forms].sort((a, b) => b.length - a.length);
    this.#pattern = ordered.length
      ? new RegExp(ordered.map((form) => RegExp.escape(form)).join('|'), 'g')
      : undefined;
    this.longest = Math.max(0, ...ordered.map((f) => Buffer.byteLength(f)));
  }

  redact(text: string): string {
    return this.#pattern ? text.replace(this.#pattern, MARKER) : text;
  }
}

/** As it is, inside a JSON string, and inside a URL. */
function formsOf(secret: string): string[] {
  return [
    secret,
    JSON.stringify(secret).slice(1, -1),
    encodeURIComponent(secret.toWellFormed()),
  ];
}
