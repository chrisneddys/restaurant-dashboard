import { describe, it, expect } from "vitest"
import { classifyUtterance, echoOf, MIN_BARGE_WORDS, normalizeWords } from "@/lib/chat/voice/barge-in"

describe("classifyUtterance", () => {
  it("noise: empty, fillers, the phrases models invent for silence", () => {
    for (const t of ["", "uh", "Um.", "hmm", "uh um", "Thank you.", "Thanks for watching!", "you"]) {
      expect(classifyUtterance(t)).toBe("noise")
    }
  })

  it("over an answer, one stray word is noise; two words is a question", () => {
    expect(classifyUtterance("Glendale.", MIN_BARGE_WORDS)).toBe("noise")
    expect(classifyUtterance("uh Glendale", MIN_BARGE_WORDS)).toBe("noise")
    expect(classifyUtterance("Glendale yesterday?", MIN_BARGE_WORDS)).toBe("question")
    expect(classifyUtterance("Glendale.")).toBe("question")
  })

  it("stop commands", () => {
    for (const t of ["Stop.", "stop talking", "Quiet!", "be quiet", "OK, stop."]) {
      expect(classifyUtterance(t, MIN_BARGE_WORDS)).toBe("stop")
    }
    expect(classifyUtterance("Stop, what about Hollywood?", MIN_BARGE_WORDS)).toBe("question")
  })
})

describe("echoOf", () => {
  const read = ["Glendale sold $4,210 yesterday.", "Labor was 28% of sales."]
  it("is the speaker when most words repeat what was read, numbers aside", () => {
    expect(echoOf("Glendale sold four thousand two hundred ten yesterday", read)).toBe(true)
    expect(echoOf("labor was twenty eight percent", read)).toBe(true)
  })
  it("is the owner when the words are new", () => {
    expect(echoOf("What about Hollywood labor?", read)).toBe(false)
  })
  it("normalizes money into one token", () => {
    expect(normalizeWords("$4,210.50 sold.")).toEqual(["4210.50", "sold"])
  })
})
