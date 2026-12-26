export const TRAILING_WORDS_MS = 700;

type HandOver = (callIsEnding: boolean) => Promise<void>;

export class JobsOnTheWay {
  private readonly waiting = new Map<HandOver, ReturnType<typeof setTimeout>>();
  private readonly going = new Set<Promise<void>>();

  add(handOver: HandOver): void {
    const timer = setTimeout(() => this.go(handOver, false), TRAILING_WORDS_MS);
    timer.unref();
    this.waiting.set(handOver, timer);
  }

  handOverNow(): void {
    for (const handOver of this.waiting.keys()) this.go(handOver, true);
  }

  forget(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }

  whenAllAreWithTheBot(then: () => void): void {
    if (!this.going.size) return then();
    void Promise.all(this.going).then(() => this.whenAllAreWithTheBot(then));
  }

  private go(handOver: HandOver, callIsEnding: boolean): void {
    clearTimeout(this.waiting.get(handOver));
    this.waiting.delete(handOver);
    const going = handOver(callIsEnding).finally(() => this.going.delete(going));
    this.going.add(going);
  }
}
