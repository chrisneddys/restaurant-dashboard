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
 * Pure: `send` is how the hook hands a chunk to the data channel.
 */

/** Batches stop growing past this many characters. */
export const MAX_CHUNK_CHARS = 600

export class SpeechQueue {
  private queued: string[] = []
  private inFlight = false
  private seq = 0
  /** Bumped on cancel so a late `response.done` from a cancelled answer is ignored. */
  private generation = 0

  constructor(private readonly send: (text: string, seq: number) => void) {}

  enqueue(sentence: string): void {
    this.queued.push(sentence)
    if (!this.inFlight) this.next()
  }

  /** The in-flight response finished generating (`response.done`). */
  responseDone(): void {
    this.inFlight = false
    this.next()
  }

  cancel(): void {
    this.queued = []
    this.inFlight = false
    this.generation++
  }

  get busy(): boolean {
    return this.inFlight || this.queued.length > 0
  }

  get currentGeneration(): number {
    return this.generation
  }

  private next(): void {
    if (this.queued.length === 0) return
    let text = this.queued.shift() as string
    while (this.queued.length > 0 && text.length + 1 + this.queued[0].length <= MAX_CHUNK_CHARS) {
      text += " " + (this.queued.shift() as string)
    }
    this.inFlight = true
    this.send(text, ++this.seq)
  }
}
