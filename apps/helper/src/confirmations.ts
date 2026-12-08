import { randomUUID } from "node:crypto";
import { notAllowed } from "./failure.ts";

export const CONFIRMATION_LIFETIME_MS = 5 * 60 * 1000;
export const MAX_OPEN_CONFIRMATIONS = 16;
/** How many spent ids are remembered, so a late or second use is told `confirmation-expired` rather than `-required`. */
const MAX_SPENT_CONFIRMATIONS = 64;

/**
 * What the user confirmed, as a preview built from the host shows it: the target's identity (such as a disk's
 * fingerprint or a pool's GUID) and the names of everything that goes. Sizes aren't part of it: they may drift.
 */
export interface ConfirmationIdentity {
  readonly target: string;
  readonly goes: readonly string[];
}

export interface ConfirmationRequest {
  /** The destructive operation, such as `disk.wipe`. */
  readonly operation: string;
  /** The target as the request names it, such as a bus id or a pool name. */
  readonly target: string;
  readonly phrase: string;
  /** Answered to the caller as it is, for the screen to show. */
  readonly preview: unknown;
  readonly identity: ConfirmationIdentity;
}

export interface IssuedConfirmation {
  readonly confirmationId: string;
  readonly phrase: string;
  readonly preview: unknown;
  /** ISO 8601. */
  readonly expiresAt: string;
}

export interface ConfirmationAttempt {
  readonly operation: string;
  readonly target: string;
  /** As the user typed it. */
  readonly typed: string;
  /** The identity a preview built now shows. */
  readonly identityNow: ConfirmationIdentity;
}

interface OpenConfirmation extends ConfirmationRequest {
  readonly expiresAtMs: number;
}

export interface ConfirmationStoreOptions {
  /** Milliseconds since the epoch. Default `Date.now`. */
  readonly now?: () => number;
}

/**
 * Typed confirmations of destructive operations (platform 0016): issued by the helper with a preview, used up by the
 * first request that names them, whether it is refused or not. Kept in memory only, so a helper restart drops them.
 */
export class ConfirmationStore {
  /** By id, oldest first. */
  private readonly open = new Map<string, OpenConfirmation>();
  /** Ids used up, expired or dropped, oldest first. */
  private readonly spent = new Set<string>();
  private readonly now: () => number;

  constructor({ now = Date.now }: ConfirmationStoreOptions = {}) {
    this.now = now;
  }

  issue(request: ConfirmationRequest): IssuedConfirmation {
    this.dropExpired();
    for (const id of this.open.keys()) {
      if (this.open.size < MAX_OPEN_CONFIRMATIONS) break;
      this.spend(id);
    }
    const confirmationId = randomUUID();
    const expiresAtMs = this.now() + CONFIRMATION_LIFETIME_MS;
    this.open.set(confirmationId, { ...request, expiresAtMs });
    return { confirmationId, phrase: request.phrase, preview: request.preview, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  /**
   * Uses the confirmation up, then checks it against the request. Refuses with `NotAllowed` and a reason when there
   * is none, it has expired or was used, it was for another operation or target or the typed text isn't the phrase,
   * or the target has changed since it was issued.
   */
  consume(id: string | undefined, attempt: ConfirmationAttempt): void {
    if (id === undefined) throw notAllowed("This operation needs a typed confirmation.", "confirmation-required");
    const confirmation = this.open.get(id);
    if (confirmation === undefined) {
      if (this.spent.has(id)) throw notAllowed("The confirmation has expired or was already used.", "confirmation-expired");
      throw notAllowed("The confirmation is not known.", "confirmation-required");
    }
    this.spend(id);
    if (this.now() >= confirmation.expiresAtMs) throw notAllowed("The confirmation has expired.", "confirmation-expired");
    if (confirmation.operation !== attempt.operation || confirmation.target !== attempt.target) {
      throw notAllowed("The confirmation was given for another operation or target.", "confirmation-mismatch");
    }
    if (attempt.typed.trim() !== confirmation.phrase) {
      throw notAllowed("The typed text doesn't match the confirmation phrase.", "confirmation-mismatch");
    }
    if (!sameIdentity(confirmation.identity, attempt.identityNow)) {
      throw notAllowed("The target has changed since the confirmation was given.", "confirmation-stale");
    }
  }

  private dropExpired(): void {
    const now = this.now();
    for (const [id, confirmation] of this.open) {
      if (now >= confirmation.expiresAtMs) this.spend(id);
    }
  }

  private spend(id: string): void {
    this.open.delete(id);
    this.spent.add(id);
    for (const oldest of this.spent) {
      if (this.spent.size <= MAX_SPENT_CONFIRMATIONS) break;
      this.spent.delete(oldest);
    }
  }
}

function sameIdentity(issued: ConfirmationIdentity, now: ConfirmationIdentity): boolean {
  if (issued.target !== now.target) return false;
  const goesNow = new Set(now.goes);
  return new Set(issued.goes).size === goesNow.size && issued.goes.every((name) => goesNow.has(name));
}
