// ServUO keeps one action clock per character (Mobile.NextActionTime, Mobile.ActionDelay = 500 ms):
// a double-click (UseReq), a lift (Lift), a war mode change (SetWarMode, SA on) and a bandage target
// each set it, and one sooner is refused with "You must wait to perform another action" (500119).
// The client keeps the same clock: each such action goes out in order, a full delay after the last,
// with a margin for the way the packets travel.
export const ACTION_GAP_MS = 600;

export class ActionClock {
  private next = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly gapMs = ACTION_GAP_MS) {}

  /** Runs `action` once the action delay since the last one is over; actions keep their order. */
  act<T>(action: () => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const wait = this.next - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      this.next = Date.now() + this.gapMs;
      return action();
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Runs `action` once every action queued before it has gone out; it spends no action delay. */
  after<T>(action: () => T | Promise<T>): Promise<T> {
    const run = this.chain.then(() => action());
    this.chain = run.catch(() => undefined);
    return run;
  }
}
