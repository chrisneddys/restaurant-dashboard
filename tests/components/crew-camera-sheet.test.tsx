// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, waitFor } from "@testing-library/react"
import { CameraSheet } from "@/app/checks/[code]/crew-sheets"
import { T } from "@/app/checks/[code]/crew-check-client"

/**
 * Task photos come from a live camera view, never a picker: the sheet asks
 * for the back camera, offers no file input, says so in plain words when the
 * camera is blocked, and stops the camera when it closes.
 */

function stubCamera(impl: () => Promise<MediaStream>) {
  const getUserMedia = vi.fn(impl)
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } })
  return getUserMedia
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "mediaDevices")
})

describe("CameraSheet", () => {
  it("asks for the back camera and has nothing to pick a saved picture from", async () => {
    const stop = vi.fn()
    const getUserMedia = stubCamera(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream)
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
    const { unmount } = render(<CameraSheet t={T.en} title="Wipe the counter" onShot={vi.fn()} onClosed={vi.fn()} />)
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1))
    const asked = getUserMedia.mock.calls[0] as unknown as [MediaStreamConstraints]
    expect(asked[0].video).toMatchObject({ facingMode: { ideal: "environment" } })
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(document.querySelector("video")).not.toBeNull()
    unmount()
    expect(stop).toHaveBeenCalled()
  })

  it("says the camera is blocked, in Spanish too, and Try again asks again", async () => {
    const getUserMedia = stubCamera(async () => {
      throw new DOMException("denied", "NotAllowedError")
    })
    render(<CameraSheet t={T.es} title="Limpiar" onShot={vi.fn()} onClosed={vi.fn()} />)
    await waitFor(() => expect(document.body.textContent).toContain(T.es.cameraBlocked))
    const again = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === T.es.tryAgain)!
    await act(async () => {
      fireEvent.click(again)
    })
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2))
  })

  it("says no camera was found when the phone has none", async () => {
    stubCamera(async () => {
      throw new DOMException("none", "NotFoundError")
    })
    render(<CameraSheet t={T.en} title="Wipe" onShot={vi.fn()} onClosed={vi.fn()} />)
    await waitFor(() => expect(document.body.textContent).toContain(T.en.cameraNone))
  })
})
