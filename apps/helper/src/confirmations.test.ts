import { describe, expect, it } from "vitest";
import {
  CONFIRMATION_LIFETIME_MS,
  ConfirmationStore,
  MAX_OPEN_CONFIRMATIONS,
  type ConfirmationAttempt,
  type ConfirmationRequest,
} from "./confirmations.ts";
import { toHelperFailure } from "./failure.ts";

const START = Date.parse("2026-12-08T10:00:00.000Z");
const IDENTITY = { target: "1111:2222:S", goes: ["sdb1", "pool backup"] };
const REQUEST: ConfirmationRequest = {
  operation: "disk.wipe",
  target: "2-4",
  phrase: "WD Elements",
  preview: { busId: "2-4", partitions: 1 },
  identity: IDENTITY,
};
const ATTEMPT: ConfirmationAttempt = { operation: "disk.wipe", target: "2-4", typed: "WD Elements", identityNow: IDENTITY };

function storeWithClock(): { store: ConfirmationStore; advance: (ms: number) => void } {
  let now = START;
  return { store: new ConfirmationStore({ now: () => now }), advance: (ms) => (now += ms) };
}

/** `code/reason` of the refusal, or `none`. */
function refusalOf(consume: () => void): string {
  try {
    consume();
  } catch (error) {
    const failure = toHelperFailure(error);
    return `${failure.code}/${failure.reason ?? ""}`;
  }
  return "none";
}

describe("ConfirmationStore", () => {
  it("issues a UUID with the phrase, the preview and an expiry 5 minutes on", () => {
    const { store } = storeWithClock();
    const issued = store.issue(REQUEST);
    expect(issued).toEqual({
      confirmationId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      phrase: "WD Elements",
      preview: REQUEST.preview,
      expiresAt: "2026-12-08T10:05:00.000Z",
    });
    expect(store.issue(REQUEST).confirmationId).not.toBe(issued.confirmationId);
  });

  it("takes the exact phrase, trimmed of surrounding spaces", () => {
    const { store } = storeWithClock();
    const { confirmationId } = store.issue(REQUEST);
    expect(refusalOf(() => store.consume(confirmationId, { ...ATTEMPT, typed: "  WD Elements\n" }))).toBe("none");
  });

  it("is used up by the first use", () => {
    const { store } = storeWithClock();
    const { confirmationId } = store.issue(REQUEST);
    store.consume(confirmationId, ATTEMPT);
    expect(refusalOf(() => store.consume(confirmationId, ATTEMPT))).toBe("NotAllowed/confirmation-expired");
  });

  it("is used up by a refused attempt too", () => {
    const { store } = storeWithClock();
    const { confirmationId } = store.issue(REQUEST);
    expect(refusalOf(() => store.consume(confirmationId, { ...ATTEMPT, typed: "wrong" }))).toBe("NotAllowed/confirmation-mismatch");
    expect(refusalOf(() => store.consume(confirmationId, ATTEMPT))).toBe("NotAllowed/confirmation-expired");
  });

  describe("confirmation-required", () => {
    it("refuses a request without a confirmation", () => {
      const { store } = storeWithClock();
      expect(refusalOf(() => store.consume(undefined, ATTEMPT))).toBe("NotAllowed/confirmation-required");
    });

    it("refuses an id it never issued", () => {
      const { store } = storeWithClock();
      store.issue(REQUEST);
      expect(refusalOf(() => store.consume("6f1c3b0e-2d6a-4a53-9a43-5a8a1f0f7d11", ATTEMPT))).toBe("NotAllowed/confirmation-required");
    });

    it("forgets every confirmation when the helper restarts", () => {
      const { confirmationId } = storeWithClock().store.issue(REQUEST);
      expect(refusalOf(() => storeWithClock().store.consume(confirmationId, ATTEMPT))).toBe("NotAllowed/confirmation-required");
    });
  });

  describe("confirmation-expired", () => {
    it("takes one just before 5 minutes and refuses one at 5 minutes", () => {
      const { store, advance } = storeWithClock();
      const early = store.issue(REQUEST).confirmationId;
      const late = store.issue(REQUEST).confirmationId;
      advance(CONFIRMATION_LIFETIME_MS - 1);
      expect(refusalOf(() => store.consume(early, ATTEMPT))).toBe("none");
      advance(1);
      expect(refusalOf(() => store.consume(late, ATTEMPT))).toBe("NotAllowed/confirmation-expired");
    });

    it("refuses one dropped when the 17th was issued", () => {
      const { store } = storeWithClock();
      const ids = Array.from({ length: MAX_OPEN_CONFIRMATIONS + 1 }, () => store.issue(REQUEST).confirmationId);
      expect(refusalOf(() => store.consume(ids[0], ATTEMPT))).toBe("NotAllowed/confirmation-expired");
      for (const id of ids.slice(1)) expect(refusalOf(() => store.consume(id, ATTEMPT))).toBe("none");
    });

    it("counts only open confirmations against the 16, so expired ones make room first", () => {
      const { store, advance } = storeWithClock();
      const stale = store.issue(REQUEST).confirmationId;
      advance(CONFIRMATION_LIFETIME_MS);
      const ids = Array.from({ length: MAX_OPEN_CONFIRMATIONS }, () => store.issue(REQUEST).confirmationId);
      expect(refusalOf(() => store.consume(stale, ATTEMPT))).toBe("NotAllowed/confirmation-expired");
      for (const id of ids) expect(refusalOf(() => store.consume(id, ATTEMPT))).toBe("none");
    });
  });

  describe("confirmation-mismatch", () => {
    const cases: Record<string, Partial<ConfirmationAttempt>> = {
      "another operation": { operation: "pool.destroy" },
      "another target": { target: "2-5" },
      "other text": { typed: "WD" },
      "another case": { typed: "wd elements" },
      "inner spaces": { typed: "WD  Elements" },
    };
    for (const [name, change] of Object.entries(cases)) {
      it(`refuses ${name}`, () => {
        const { store } = storeWithClock();
        const { confirmationId } = store.issue(REQUEST);
        expect(refusalOf(() => store.consume(confirmationId, { ...ATTEMPT, ...change }))).toBe("NotAllowed/confirmation-mismatch");
      });
    }
  });

  describe("confirmation-stale", () => {
    const cases: Record<string, ConfirmationAttempt["identityNow"]> = {
      "another target identity": { ...IDENTITY, target: "1111:2222:T" },
      "something more that goes": { ...IDENTITY, goes: [...IDENTITY.goes, "sdb2"] },
      "something less that goes": { ...IDENTITY, goes: ["sdb1"] },
      "a renamed thing that goes": { ...IDENTITY, goes: ["sdb1", "pool archive"] },
    };
    for (const [name, identityNow] of Object.entries(cases)) {
      it(`refuses ${name}`, () => {
        const { store } = storeWithClock();
        const { confirmationId } = store.issue(REQUEST);
        expect(refusalOf(() => store.consume(confirmationId, { ...ATTEMPT, identityNow }))).toBe("NotAllowed/confirmation-stale");
      });
    }

    it("takes the same things that go in another order", () => {
      const { store } = storeWithClock();
      const { confirmationId } = store.issue(REQUEST);
      const identityNow = { ...IDENTITY, goes: IDENTITY.goes.toReversed() };
      expect(refusalOf(() => store.consume(confirmationId, { ...ATTEMPT, identityNow }))).toBe("none");
    });
  });
});
