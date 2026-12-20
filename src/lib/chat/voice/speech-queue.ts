/**
 * Which answer text goes to the voice next, and when.
 *
 * One read-aloud response is in flight at a time, so audio never overlaps and
 * always plays in answer order. The first sentence goes the moment it is
 * complete (that is the latency the owner hears). Sentences that complete
 * while it is being voiced are batched into the NEXT request rather than sent
 * one by one: fewer requests means fewer seams between them, and the server
 * keeps generating ahead of playback, so the voice runs on without gaps.
 *
 * It can also be HELD: when the owner may be talking over the answer, the
 * engine puts the sentences that were not heard yet back at the front and
 * holds the queue. Text that keeps streaming in is queued behind them. On
 * `resume()` reading carries on from the first unheard sentence; on
 * `cancel()` it is all dropped.
 *
 * Pure: `send` is how the hook hands a chunk to the data channel, with the
 * sentences it was made of.
 */

/** Batches stop growing past this many characters. */
export const MAX_CHUNK_CHARS = 600

export class SpeechQueue {
  private queued: string[] = []
  private inFlight = false
  private held = false
  private seq = 0
  /** Bumped on cancel so a late `response.done` from a cancelled answer is ignored. */
  private generation = 0

  constructor(private readonly send: (text: string, seq: number, sentences: string[]) => void) {}

  enqueue(sentence: string): void {
    this.queued.push(sentence)
    if (!this.inFlight) this.next()
  }

  /**
   * Stop sending and forget the response in flight; `unheard` (the sentences
   * already sent that the owner has not heard yet) go back at the front.
   */
  hold(unheard: readonly string[]): void {
    this.queued = [...unheard, ...this.queued]
    this.inFlight = false
    this.held = true
    this.generation++
  }

  /** Carry on from the first unheard sentence. */
  resume(): void {
    if (!this.held) return
    this.held = false
    if (!this.inFlight) this.next()
  }

  get isHeld(): boolean {
    return this.held
  }

  /** Sentences waiting (held or not), for a caller deciding whether anything is left to say. */
  get pending(): number {
    return this.queued.length
  }

  /** The in-flight response finished generating (`response.done`). */
  responseDone(): void {
    this.inFlight = false
    this.next()
  }

  cancel(): void {
    this.queued = []
    this.inFlight = false
    this.held = false
    this.generation++
  }

  /** Something is being voiced or is about to be. A held queue is not busy. */
  get busy(): boolean {
    return this.inFlight || (!this.held && this.queued.length > 0)
  }

  get currentGeneration(): number {
    return this.generation
  }

  private next(): void {
    if (this.held || this.queued.length === 0) return
    const sentences = [this.queued.shift() as string]
    let text = sentences[0]
    while (this.queued.length > 0 && text.length + 1 + this.queued[0].length <= MAX_CHUNK_CHARS) {
      const s = this.queued.shift() as string
      sentences.push(s)
      text += " " + s
    }
    this.inFlight = true
    this.send(text, ++this.seq, sentences)
  }
}
