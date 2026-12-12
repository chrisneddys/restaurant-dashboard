"use client"

import { useEffect, useRef } from "react"
import * as THREE from "three"
import type { AgentsBuilding } from "@/lib/counter/adapters/agents"

/**
 * The dashboard as a building: six floors, bottom to top Code and tests, Live
 * data, Jobs and syncs, Queries, Server, Pages. A floor's colour is its health
 * (good, warn, bad tokens). A scan line moves across the floor an agent is
 * checking, and that agent's robot floats beside it. Slow turn; drag to turn.
 *
 * Loaded with `next/dynamic` only (three.js stays out of every first load).
 * Colours come from `counter.css` tokens: each is resolved through a 1×1
 * canvas, since three cannot read `oklch()` or `light-dark()`, and resolved
 * again when the theme changes.
 */
const TOKENS = ["--ct-good", "--ct-warn", "--ct-bad", "--ct-accent", "--ct-surface", "--ct-line-strong", "--ct-sunk", "--ct-ink"] as const
type Tok = (typeof TOKENS)[number]

function resolveColours(el: HTMLElement): Record<Tok, THREE.Color> {
  const cs = getComputedStyle(el)
  const c = document.createElement("canvas")
  c.width = c.height = 1
  const ctx = c.getContext("2d", { willReadFrequently: true })
  const out = {} as Record<Tok, THREE.Color>
  for (const t of TOKENS) {
    // A probe element resolves light-dark() for the current scheme.
    const probe = document.createElement("span")
    probe.style.color = `var(${t})`
    el.appendChild(probe)
    const val = getComputedStyle(probe).color || cs.color
    probe.remove()
    if (ctx) {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = val
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      out[t] = new THREE.Color(r / 255, g / 255, b / 255)
    } else out[t] = new THREE.Color(0.5, 0.5, 0.5)
  }
  return out
}

export default function AgentBuilding({ data }: { data: AgentsBuilding }) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(data)
  useEffect(() => {
    latest.current = data
  }, [data])

  useEffect(() => {
    const el = host.current
    if (!el) return
    const canvas = document.createElement("canvas")
    canvas.className = "ag-building__canvas"
    canvas.setAttribute("aria-hidden", "true")
    el.prepend(canvas)
    const tagsEl = el.querySelector<HTMLDivElement>(".ag-building__tags")!

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    } catch {
      canvas.remove()
      el.dataset.no3d = "true"
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera(36, 1, 0.1, 200)
    scene.add(new THREE.HemisphereLight(new THREE.Color(1, 1, 1), new THREE.Color(0, 0, 0), 0.8))
    const key = new THREE.DirectionalLight(new THREE.Color(1, 1, 1), 0.6)
    key.position.set(5, 10, 7)
    scene.add(key)

    let col = resolveColours(el)
    const root = new THREE.Group()
    scene.add(root)

    const grid = new THREE.GridHelper(16, 32, col["--ct-line-strong"], col["--ct-line-strong"])
    ;(grid.material as THREE.Material).transparent = true
    ;(grid.material as THREE.Material).opacity = 0.35
    root.add(grid)
    const baseMat = new THREE.MeshStandardMaterial({ color: col["--ct-sunk"] })
    const base = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.3, 3.4), baseMat)
    base.position.y = 0.15
    root.add(base)

    const FH = 0.95, GAP = 0.12, W = 3.6, D = 2.4
    type Floor = { mat: THREE.MeshStandardMaterial; edge: THREE.LineBasicMaterial; wins: THREE.MeshBasicMaterial; scan: THREE.Mesh; y: number; tag: HTMLDivElement; anchor: THREE.Object3D; health: string }
    const floors = new Map<string, Floor>()
    const tags: { el: HTMLElement; obj: THREE.Object3D }[] = []
    latest.current.floors.forEach((f, i) => {
      const y = 0.3 + i * (FH + GAP) + FH / 2
      const g = new THREE.Group()
      g.position.y = y
      root.add(g)
      const mat = new THREE.MeshStandardMaterial({ color: col["--ct-surface"], emissive: col["--ct-good"], emissiveIntensity: 0.15, transparent: true, opacity: 0.9, roughness: 0.4 })
      const box = new THREE.Mesh(new THREE.BoxGeometry(W, FH, D), mat)
      g.add(box)
      const edge = new THREE.LineBasicMaterial({ color: col["--ct-good"] })
      g.add(new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), edge))
      const wins = new THREE.MeshBasicMaterial({ color: col["--ct-good"], transparent: true, opacity: 0.3 })
      const winGeo = new THREE.PlaneGeometry(0.32, 0.42)
      for (let k = 0; k < 7; k++)
        for (const z of [D / 2 + 0.005, -D / 2 - 0.005]) {
          const w = new THREE.Mesh(winGeo, wins)
          w.position.set(-W / 2 + 0.35 + k * 0.48, 0, z)
          if (z < 0) w.rotation.y = Math.PI
          g.add(w)
        }
      const scan = new THREE.Mesh(new THREE.BoxGeometry(W + 0.08, 0.025, D + 0.08), new THREE.MeshBasicMaterial({ color: col["--ct-ink"], transparent: true, opacity: 0 }))
      g.add(scan)
      const anchor = new THREE.Object3D()
      anchor.position.set(W / 2 + 0.2, 0, 0)
      g.add(anchor)
      const tag = document.createElement("div")
      tag.className = "ag-building__tag"
      const name = document.createElement("b")
      name.textContent = f.name
      const small = document.createElement("small")
      tag.append(name, small)
      tagsEl.appendChild(tag)
      floors.set(f.id, { mat, edge, wins, scan, y, tag, anchor, health: "clean" })
      tags.push({ el: tag, obj: anchor })
    })
    const roofY = 0.3 + floors.size * (FH + GAP)
    const roof = new THREE.Mesh(new THREE.BoxGeometry(W + 0.2, 0.12, D + 0.2), baseMat)
    roof.position.y = roofY
    root.add(roof)
    const beaconMat = new THREE.MeshBasicMaterial({ color: col["--ct-accent"] })
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.2, 8), beaconMat)
    mast.position.set(1.2, roofY + 0.6, 0.6)
    root.add(mast)
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), beaconMat)
    beacon.position.set(1.2, roofY + 1.25, 0.6)
    root.add(beacon)

    const loader = new THREE.TextureLoader()
    const bots = latest.current.agents.map((a, idx) => {
      const tex = loader.load(a.img)
      tex.colorSpace = THREE.SRGBColorSpace
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0 }))
      s.scale.set(0.8, 1.06, 1)
      root.add(s)
      return { id: a.id, s, idx }
    })

    const paint = () => {
      const tone = { clean: col["--ct-good"], open: col["--ct-warn"], urgent: col["--ct-bad"] } as const
      for (const f of latest.current.floors) {
        const fl = floors.get(f.id)
        if (!fl) continue
        const c = tone[f.health]
        fl.health = f.health
        fl.mat.color.copy(col["--ct-surface"])
        fl.mat.emissive.copy(c)
        fl.edge.color.copy(c)
        fl.wins.color.copy(c)
        fl.tag.dataset.health = f.health
        fl.tag.querySelector("small")!.textContent = f.open ? `${f.open} open${f.health === "urgent" ? ", urgent" : ""}` : "clean"
      }
      baseMat.color.copy(col["--ct-sunk"])
      beaconMat.color.copy(col["--ct-accent"])
      ;(scan0()).forEach((m) => m.color.copy(col["--ct-ink"]))
    }
    const scan0 = () => [...floors.values()].map((f) => f.scan.material as THREE.MeshBasicMaterial)
    paint()

    const themeObs = new MutationObserver(() => {
      col = resolveColours(el)
      paint()
    })
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] })
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    const onScheme = () => {
      col = resolveColours(el)
      paint()
    }
    mq.addEventListener("change", onScheme)

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let yaw = 0.6, pitch = 0.32, idle = 9
    let drag: { x: number; y: number; yaw: number; pitch: number } | null = null
    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY, yaw, pitch }
      canvas.setPointerCapture(e.pointerId)
    }
    const move = (e: PointerEvent) => {
      if (!drag) return
      yaw = drag.yaw - (e.clientX - drag.x) * 0.006
      pitch = Math.max(0.05, Math.min(1, drag.pitch + (e.clientY - drag.y) * 0.004))
      idle = 0
    }
    const up = () => {
      drag = null
    }
    canvas.addEventListener("pointerdown", down)
    canvas.addEventListener("pointermove", move)
    canvas.addEventListener("pointerup", up)
    canvas.addEventListener("pointercancel", up)

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight
      renderer.setSize(w, h, false)
      cam.aspect = w / Math.max(1, h)
      cam.updateProjectionMatrix()
    })
    ro.observe(el)

    let painted = latest.current
    const v = new THREE.Vector3()
    let last = performance.now()
    let raf = 0
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (document.hidden) return
      if (painted !== latest.current) {
        painted = latest.current
        paint()
      }
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      idle += dt
      if (!drag && !still && idle > 2) yaw += dt * 0.12
      const w = el.clientWidth, h = el.clientHeight
      const dist = w < 560 ? 15.5 : 12.5
      const t = now / 1000
      cam.position.set(Math.sin(yaw) * Math.cos(pitch) * dist, 3.4 + Math.sin(pitch) * dist, Math.cos(yaw) * Math.cos(pitch) * dist)
      cam.lookAt(0, 3.4, 0)

      const checking = new Set<string>()
      for (const b of bots) {
        const a = latest.current.agents.find((x) => x.id === b.id)
        const on = (a?.checking ?? []).filter((x) => floors.has(x))
        const mat = b.s.material as THREE.SpriteMaterial
        if (on.length) {
          const fid = on[still ? 0 : Math.floor((t + b.idx * 2) / 5) % on.length]
          checking.add(fid)
          const fl = floors.get(fid)!
          const ang = yaw + 1.2 + b.idx * 0.35
          const k = Math.min(1, dt * 3)
          b.s.position.x += (Math.sin(ang) * 2.75 - b.s.position.x) * k
          b.s.position.z += (Math.cos(ang) * 2.75 - b.s.position.z) * k
          b.s.position.y += (fl.y + (still ? 0 : Math.sin(t * 3 + b.idx) * 0.05) - b.s.position.y) * Math.min(1, dt * 2.5)
          mat.opacity = Math.min(1, mat.opacity + dt * 2)
        } else mat.opacity = Math.max(0, mat.opacity - dt * 2)
      }
      for (const [id, fl] of floors) {
        fl.mat.emissiveIntensity = fl.health === "urgent" ? 0.35 + (still ? 0 : 0.2 * Math.sin(t * 5)) : fl.health === "open" ? 0.28 : 0.15
        const sm = fl.scan.material as THREE.MeshBasicMaterial
        if (checking.has(id)) {
          sm.opacity = 0.75
          fl.scan.position.y = still ? 0 : Math.sin(t * 2.2) * (FH / 2 - 0.04)
        } else sm.opacity = 0
      }
      beacon.scale.setScalar(still ? 1 : 1 + 0.3 * Math.sin(t * 3))
      renderer.render(scene, cam)
      for (const tg of tags) {
        tg.obj.getWorldPosition(v)
        v.project(cam)
        tg.el.style.transform = `translate(${(v.x * 0.5 + 0.5) * w + 8}px, ${(-v.y * 0.5 + 0.5) * h}px) translateY(-50%)`
      }
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      themeObs.disconnect()
      mq.removeEventListener("change", onScheme)
      renderer.dispose()
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        mats.forEach((x) => x.dispose())
      })
      canvas.remove()
      tagsEl.replaceChildren()
    }
  }, [])

  return (
    <div ref={host} className="ag-building" role="img" aria-label={`The dashboard as a building. ${data.floors.map((f) => `${f.name}: ${f.open ? `${f.open} open` : "clean"}`).join("; ")}.`}>
      <div className="ag-building__tags" />
      <div className="ag-building__key">
        <span data-health="clean">Clean</span>
        <span data-health="open">Open problems</span>
        <span data-health="urgent">Urgent</span>
        <span data-health="checking">Being checked</span>
      </div>
      <div className="ag-building__hint">Drag to turn</div>
    </div>
  )
}
