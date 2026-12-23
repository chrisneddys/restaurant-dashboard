import { describe, it, expect } from "vitest"
import { checkSpokenNumbers, spokenNumbers, writtenNumbers } from "@/lib/chat/voice/sentences"

describe("writtenNumbers", () => {
  it("reads money, percents and plain numbers; skips bare years; knows k/M", () => {
    expect(writtenNumbers("Sales $2,140.50, labor 27.4%, 12 covers in 2026.")).toEqual([[2140.5], [27.4], [12]])
    expect(writtenNumbers("Up $12.4k")).toEqual([[12.4, 12400]])
  })
})

describe("spokenNumbers", () => {
  it("parses digits and English number words", () => {
    expect(spokenNumbers("Sales were $4,210 and 27.4%.").values).toEqual([4210, 27.4])
    expect(spokenNumbers("twelve thousand four hundred thirty dollars").values).toEqual([12430])
    expect(spokenNumbers("twelve thousand four hundred and thirty").values).toEqual([12430])
    expect(spokenNumbers("two thousand one hundred forty dollars and fifty cents").values).toEqual([2140.5])
    expect(spokenNumbers("twenty-seven point four percent").values).toEqual([27.4])
    expect(spokenNumbers("point five percent").values).toEqual([0.5])
    expect(spokenNumbers("a hundred covers on December nineteenth").values).toEqual([100, 19])
    expect(spokenNumbers("twelve point four thousand").values).toEqual([12400])
  })

  it("splits run-on numbers rather than adding them", () => {
    expect(spokenNumbers("twenty twenty-six").values).toEqual([20, 26])
  })

  it("says when it could not follow the words", () => {
    expect(spokenNumbers("hundred thousand").reliable).toBe(false)
  })
})

describe("checkSpokenNumbers", () => {
  it("ok when every written number was said, in digits or words", () => {
    expect(checkSpokenNumbers("Glendale sold $4,210.", "Glendale sold four thousand two hundred ten dollars.")).toBe("ok")
    expect(checkSpokenNumbers("Labor was 28%.", "Labor was 28%.")).toBe("ok")
    expect(checkSpokenNumbers("No numbers here.", "No numbers here.")).toBe("ok")
    expect(checkSpokenNumbers("On Dec 19, 2026 we sold 40.", "On December nineteenth, twenty twenty-six, we sold forty.")).toBe("ok")
  })

  it("does not hold invoice numbers, dates and times to their digits", () => {
    expect(checkSpokenNumbers("Vitco #396436-00 came to $952.71 on 2026-12-22 at 7:00 PM.", "Vitco number three nine six four three six came to nine hundred fifty-two dollars and seventy-one cents on December twenty-second at seven PM.")).toBe("ok")
    expect(checkSpokenNumbers("Vitco #396436-00 came to $952.71.", "Vitco number three nine six came to nine hundred twenty-five dollars.")).toBe("mismatch")
  })

  it("takes prices said the short way", () => {
    expect(checkSpokenNumbers("It costs $9.50.", "It costs nine fifty.")).toBe("ok")
    expect(checkSpokenNumbers("It costs $0.85.", "It costs eighty-five cents.")).toBe("ok")
    expect(checkSpokenNumbers("It costs $9.50.", "It costs nine fifteen.")).toBe("mismatch")
  })

  it("mismatch when a number was changed, rounded or dropped", () => {
    expect(checkSpokenNumbers("Glendale sold $4,210.", "Glendale sold four thousand one hundred twenty dollars.")).toBe("mismatch")
    expect(checkSpokenNumbers("Sales were $2,140.50.", "Sales were about two thousand dollars.")).toBe("mismatch")
    expect(checkSpokenNumbers("Labor was 27.4%.", "Labor was high.")).toBe("mismatch")
  })

  it("unchecked when there is no transcript or the words could not be followed", () => {
    expect(checkSpokenNumbers("Sales were $4,210.", "")).toBe("unchecked")
    expect(checkSpokenNumbers("Sales were $4,210.", "Sales were hundred thousand.")).toBe("unchecked")
  })
})
