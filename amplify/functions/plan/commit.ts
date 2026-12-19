/**
 * Saving a new plan safely when several phones ask at once.
 *
 * Each plan is worked out from one reading of the group and saved in one step that only succeeds if
 * nobody saved a plan in between: the group's `planVersion` must still be the one that was read.
 * If someone did save first, the group is read again and the plan worked out again, so two friends
 * reporting late at the same moment both count, instead of one overwriting the other.
 *
 * A request may carry an id. If the same id comes again (a double tap, or the app retrying after a
 * dropped connection), nothing is applied twice: the caller gets "duplicate" and returns the saved
 * plan. The last REMEMBER ids are kept on the group.
 *
 * `check` refuses a request that no longer applies to the group as it is now, for example "Kabir is
 * late" from a phone that had not yet seen that Kabir's lateness was already updated. It runs on every
 * reading, so it also catches a change that lands between two attempts.
 *
 * No AWS here: the caller passes the reads and writes in, so this can be tested offline.
 */
export const REMEMBER = 20;

export type Loaded<S> = { version: number; recent: string[]; state: S };

export type Steps<S, R> = {
  /** Reads the group as it is now, with its plan version and the request ids it has seen. */
  load(): Promise<Loaded<S>>;
  /** Throws (a refusal the app can show) when the request no longer applies to `state`. */
  check?(state: S): void;
  /** Works out what to save. Pure: no reads or writes. */
  plan(state: S, version: number): R;
  /**
   * Saves `result` as version `version + 1` with the new list of request ids, only if the group is
   * still at `version`. Returns false when someone saved first.
   */
  save(result: R, version: number, recent: string[]): Promise<boolean>;
};

export type Saved<R> = { outcome: 'saved'; result: R; version: number } | { outcome: 'duplicate' };

/** Too many other changes at once. The app asks the person to try again. */
export class Busy extends Error {
  constructor() {
    super('Lots of changes at once. Please try again.');
    this.name = 'Busy';
  }
}

export async function saveSafely<S, R>(
  steps: Steps<S, R>,
  requestId: string | null,
  attempts = 5,
  pause: (attempt: number) => Promise<void> = (n) => new Promise((ok) => setTimeout(ok, 20 * n + Math.random() * 30)),
): Promise<Saved<R>> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const { version, recent, state } = await steps.load();
    if (requestId && recent.includes(requestId)) return { outcome: 'duplicate' };
    steps.check?.(state);
    const result = steps.plan(state, version);
    const nextRecent = requestId ? [...recent, requestId].slice(-REMEMBER) : recent;
    if (await steps.save(result, version, nextRecent)) return { outcome: 'saved', result, version: version + 1 };
    if (attempt < attempts) await pause(attempt);
  }
  throw new Busy();
}
