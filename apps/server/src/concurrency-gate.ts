export type ConcurrencyBlockReason = "per-key" | "global";

export class ConcurrencyGate {
  private readonly activeByKey = new Map<string, number>();
  private activeTotal = 0;

  constructor(
    private readonly perKeyLimit: number,
    private readonly globalLimit: number
  ) {
    if (!Number.isSafeInteger(perKeyLimit) || perKeyLimit < 1) {
      throw new RangeError("perKeyLimit must be a positive safe integer");
    }
    if (!Number.isSafeInteger(globalLimit) || globalLimit < 1) {
      throw new RangeError("globalLimit must be a positive safe integer");
    }
  }

  getActive(key: string) {
    return this.activeByKey.get(key) ?? 0;
  }

  get totalActive() {
    return this.activeTotal;
  }

  acquire(key: string):
    | { ok: true; release: () => void }
    | { ok: false; reason: ConcurrencyBlockReason } {
    if (this.getActive(key) >= this.perKeyLimit) {
      return { ok: false, reason: "per-key" };
    }
    if (this.activeTotal >= this.globalLimit) {
      return { ok: false, reason: "global" };
    }

    this.activeByKey.set(key, this.getActive(key) + 1);
    this.activeTotal += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        const remaining = this.getActive(key) - 1;
        if (remaining <= 0) this.activeByKey.delete(key);
        else this.activeByKey.set(key, remaining);
        this.activeTotal = Math.max(0, this.activeTotal - 1);
      }
    };
  }
}
