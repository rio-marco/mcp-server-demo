import { randomBytes } from "node:crypto";

export class ConfirmationStore<T> {
  private readonly entries = new Map<
    string,
    { value: T; expires: number; requiresConfirmation: boolean; cancelled: boolean }
  >();

  issue(session: string, value: T, requiresConfirmation: boolean, ttlMs = 300_000): string {
    const id = randomBytes(32).toString("base64url");
    this.entries.set(`${session}:${id}`, {
      value,
      requiresConfirmation,
      expires: Date.now() + ttlMs,
      cancelled: false,
    });
    return id;
  }

  consume(session: string, id: string, confirmed: boolean): T | undefined {
    const key = `${session}:${id}`;
    const pending = this.entries.get(key);
    if (!pending || pending.expires < Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    if (pending.cancelled) return undefined;
    if (pending.requiresConfirmation && !confirmed) return undefined;
    this.entries.delete(key);
    return pending.value;
  }

  cancel(session: string, id: string):
    "cancelled" | "already-cancelled" | "foreign" | "expired" | "not-found" {
    const key = `${session}:${id}`;
    const pending = this.entries.get(key);
    if (pending) {
      if (pending.expires < Date.now()) {
        this.entries.delete(key);
        return "expired";
      }
      if (pending.cancelled) return "already-cancelled";
      pending.cancelled = true;
      return "cancelled";
    }

    for (const entryKey of this.entries.keys()) {
      if (!entryKey.endsWith(`:${id}`)) continue;
      return "foreign";
    }
    return "not-found";
  }
}
