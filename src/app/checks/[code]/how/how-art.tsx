import type { CSSProperties, ReactNode } from "react"
import type { Lang } from "@/components/count-flow/text"

/**
 * The how-to's drawings, one a step: each plays the tap it is about, over and
 * over, while its card is the one on screen. Standing still (reduced motion,
 * print, a card off to the side) each shows its finished picture. A moving
 * part names its keyframes in `--n`; crew-how.css runs them.
 */
const INK = "#1b1411"
const GREEN = "#0c6b47"
const YEL = "#fdb515"

/** A part that moves. `off` ones are only there while they move: a finger, a flash. */
function A({ n, off = false, children }: { n: string; off?: boolean; children: ReactNode }) {
  return <g className={`a${off ? " off" : ""}`} style={{ "--n": n } as CSSProperties}>{children}</g>
}
function Phone({ children }: { children: ReactNode }) {
  return (
    <g transform="translate(119,16)">
      <rect width="112" height="196" rx="18" fill="#1b1614" />
      <rect x="5" y="5" width="102" height="186" rx="14" fill="#f6f2ee" />
      {children}
    </g>
  )
}
const Bar = ({ x, y, w, o = 0.3, h = 7, fill = INK }: { x: number; y: number; w: number; o?: number; h?: number; fill?: string }) => (
  <rect x={x} y={y} width={w} height={h} rx={h / 2} fill={fill} fillOpacity={o} />
)
const Finger = () => <circle r="13" fill={INK} fillOpacity=".32" stroke="#fff" strokeWidth="2.5" />
const Word = ({ x, y, size, fill, children }: { x: number; y: number; size: number; fill: string; children: ReactNode }) => (
  <text x={x} y={y} textAnchor="middle" fontSize={size} fontWeight="700" fill={fill}>{children}</text>
)
function Tick({ x, y, r, circle = "h30", stroke = "hdraw" }: { x: number; y: number; r: number; circle?: string; stroke?: string }) {
  return (
    <>
      <A n={circle}><circle cx={x} cy={y} r={r} fill={GREEN} /></A>
      <path className="a" style={{ "--n": stroke } as CSSProperties} d={`M${x - r * 0.42} ${y + r * 0.05}l${r * 0.3} ${r * 0.32}l${r * 0.55} ${-r * 0.65}`} stroke="#fff" strokeWidth={r * 0.22} strokeLinecap="round" strokeLinejoin="round" fill="none" strokeDasharray="60" />
    </>
  )
}

const N = 11
const inEye = (a: number, b: number) => (a < 3 && b < 3) || (a > 7 && b < 3) || (a < 3 && b > 7)
const DOTS = Array.from({ length: N * N }, (_, i) => [Math.floor(i / N), i % N]).filter(([a, b]) => !inEye(a, b) && (a * 7 + b * 5 + a * b * 3) % 5 < 2)
/** A code-shaped picture, not a code that scans: the real one is on the poster. */
function Qr({ x, y, s }: { x: number; y: number; s: number }) {
  return (
    <g fill={INK}>
      <path d={DOTS.map(([a, b]) => `M${x + a * s} ${y + b * s}h${s}v${s}h${-s}z`).join("")} />
      {[[0, 0], [8, 0], [0, 8]].map(([a, b]) => (
        <rect key={`${a}${b}`} x={x + a * s + s / 2} y={y + b * s + s / 2} width={2 * s} height={2 * s} fill="none" stroke={INK} strokeWidth={s} />
      ))}
    </g>
  )
}
/** The photo in step 4: the menu boards and the counter. */
function Boards({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return (
    <svg x={x} y={y} width={w} height={h} viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
      <rect width="100" height="100" fill="#e0b25a" /><rect y="66" width="100" height="34" fill="#8f3b22" /><rect y="62" width="100" height="6" fill="#f3e3c0" />
      <rect x="12" y="14" width="35" height="36" rx="2" fill="#241a17" /><rect x="53" y="14" width="35" height="36" rx="2" fill="#241a17" />
      <path d="M17 20h18M58 20h18" stroke={YEL} strokeWidth="3" />
      <path d="M17 28h24M17 34h20M17 40h23M58 28h24M58 34h20M58 40h23" stroke="#f6ead2" strokeWidth="2" />
    </svg>
  )
}

const FOUR = [0, 1, 2, 3]

const ART: Record<string, (es: boolean) => ReactNode> = {
  scan: (es) => (
    <>
      <rect x="58" y="26" width="112" height="150" rx="8" fill="#fff" /><rect x="58" y="26" width="112" height="28" rx="8" fill="#c22a1d" />
      <Bar x={82} y={37} w={64} o={1} fill="#fff" /><Qr x={75} y={66} s={7} /><Bar x={84} y={156} w={60} />
      <A n="hphone">
        <g transform="translate(186,24)">
          <rect width="104" height="176" rx="18" fill="#1b1614" /><rect x="5" y="5" width="94" height="166" rx="14" fill="#f6f2ee" />
          <Qr x={24.5} y={34} s={5} />
          <path d="M16 44V26h18M70 26h18v18M88 82v16H70M34 98H16V82" fill="none" stroke={YEL} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <A n="hscan" off><rect x="16" y="60" width="72" height="4" rx="2" fill="#c22a1d" /></A>
          <A n="h60"><rect x="12" y="116" width="80" height="38" rx="19" fill={GREEN} /><Word x={52} y={140} size={13} fill="#fff">{es ? "Abierta" : "Open"}</Word></A>
        </g>
      </A>
    </>
  ),
  pin: () => (
    <Phone>
      {FOUR.map((i) => (
        <g key={i}>
          <circle cx={29 + i * 18} cy="42" r="6" fill="none" stroke="#8d827a" strokeWidth="2" />
          <A n={["h12", "h26", "h40", "h54"][i]}><circle cx={29 + i * 18} cy="42" r="7" fill={INK} /></A>
        </g>
      ))}
      <A n="hgreen">{FOUR.map((i) => <circle key={i} cx={29 + i * 18} cy="42" r="7.5" fill={GREEN} />)}</A>
      {Array.from({ length: 10 }, (_, k) => (k === 9 ? 10 : k)).map((k) => <circle key={k} cx={26 + (k % 3) * 30} cy={76 + Math.floor(k / 3) * 28} r="11.5" fill="#e5ddd6" />)}
      <A n="hfing" off><g transform="translate(56,104)"><Finger /></g></A>
    </Phone>
  ),
  task: () => (
    <Phone>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x="11" y={34 + i * 48} width="90" height="40" rx="12" fill="#fff" />
          <circle cx="30" cy={54 + i * 48} r="10" fill="none" stroke="#b5aaa0" strokeWidth="2.5" />
          <Bar x={47} y={47 + i * 48} w={44} o={0.65} /><Bar x={47} y={59 + i * 48} w={28} />
        </g>
      ))}
      <Tick x={30} y={54} r={11} circle="h12" stroke="h12" /><Tick x={30} y={102} r={11} />
      <A n="htap" off><g transform="translate(34,106)"><Finger /></g></A>
    </Phone>
  ),
  photo: () => (
    <>
      <g transform="translate(52,16)">
        <rect width="112" height="196" rx="18" fill="#1b1614" /><Boards x={5} y={20} w={102} h={122} />
        <A n="hflash" off><rect x="5" y="20" width="102" height="122" fill="#fff" /></A>
        <circle cx="56" cy="168" r="18" fill="none" stroke="#fff" strokeWidth="3" /><A n="hshut"><circle cx="56" cy="168" r="13" fill="#fff" /></A>
      </g>
      <g transform="translate(184,72)">
        <rect width="122" height="84" rx="18" fill="#fff" /><circle cx="20" cy="22" r="9" fill={GREEN} />
        <path d="M16 22l3 3l6-6" stroke="#fff" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <Bar x={36} y={18} w={66} o={0.65} /><rect x="36" y="34" width="42" height="40" rx="8" fill="#e5ddd6" />
        <A n="hthumb"><Boards x={36} y={34} w={42} h={40} /></A>
      </g>
    </>
  ),
  note: (es) => (
    <>
      <rect x="40" y="38" width="270" height="62" rx="20" fill="#fff" />
      <circle cx="72" cy="69" r="14" fill="none" stroke="#b5aaa0" strokeWidth="3" />
      <Bar x={98} y={56} w={118} o={0.65} h={9} /><Bar x={98} y={74} w={76} h={8} />
      <A n="hpress"><rect x="256" y="50" width="42" height="38" rx="14" fill="#e5ddd6" /><path d="M268 69h.01M277 69h.01M286 69h.01" stroke={INK} strokeWidth="6" strokeLinecap="round" /></A>
      <Tick x={72} y={69} r={15} circle="h60" stroke="hdraw2" />
      <A n="hb2"><rect x="112" y="122" width="186" height="54" rx="20" fill={INK} /><Word x={205} y={155} size={16} fill="#fff">{es ? "Se acabaron los vasos" : "We’re out of cups"}</Word></A>
      <A n="htap" off><g transform="translate(277,72)"><Finger /></g></A>
    </>
  ),
  submit: (es) => (
    <Phone>
      <circle cx="56" cy="74" r="40" fill="none" stroke="#dcd3cb" strokeWidth="8" />
      <circle className="a" style={{ "--n": "hring" } as CSSProperties} cx="56" cy="74" r="40" fill="none" stroke={GREEN} strokeWidth="8" strokeLinecap="round" strokeDasharray="252" />
      <path className="a" style={{ "--n": "hdraw2" } as CSSProperties} d="M39 75l12 12l22-25" stroke={GREEN} strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" fill="none" strokeDasharray="60" />
      <A n="hpress"><rect x="13" y="140" width="86" height="36" rx="18" fill={YEL} /><Word x={56} y={163} size={14} fill={INK}>{es ? "Enviar" : "Submit"}</Word></A>
      <A n="htap" off><g transform="translate(72,162)"><Finger /></g></A>
    </Phone>
  ),
  inventory: (es) => (
    <>
      <rect x="34" y="150" width="150" height="9" rx="3" fill="#8f3b22" />
      {[[44, 114], [90, 114], [44, 76], [90, 76]].map(([x, y], i) => (
        <A key={i} n={["h12", "h26", "h40", "h54"][i]}>
          <rect x={x} y={y} width="42" height="35" rx="4" fill="#d6a566" /><path d={`M${x + 17} ${y}h8v14h-8z`} fill="#f0dcb4" />
        </A>
      ))}
      <rect x="140" y="102" width="34" height="47" rx="8" fill="#fff" stroke="#b5aaa0" strokeWidth="2" /><path d="M141 114h32M141 125h32M141 136h32" stroke="#cfc5bb" strokeWidth="2" />
      <g transform="translate(204,16)">
        <rect width="112" height="196" rx="18" fill="#1b1614" /><rect x="5" y="5" width="102" height="186" rx="14" fill="#f6f2ee" />
        <Bar x={18} y={30} w={56} o={0.65} h={9} />
        <rect x="13" y="58" width="86" height="42" rx="14" fill="#fff" /><circle cx="29" cy="79" r="10" fill="#e5ddd6" /><path d="M25 79h8" stroke={INK} strokeWidth="2.5" />
        <circle cx="83" cy="79" r="10" fill={YEL} /><path d="M79 79h8M83 75v8" stroke={INK} strokeWidth="2.5" /><Word x={56} y={86} size={20} fill={INK}>4</Word>
        <A n="hpress"><rect x="13" y="146" width="86" height="34" rx="17" fill={YEL} /><Word x={56} y={167} size={12.5} fill={INK}>{es ? "Guardar" : "Save"}</Word></A>
        <A n="htap" off><g transform="translate(76,166)"><Finger /></g></A>
      </g>
    </>
  ),
}

export type StepId = "scan" | "pin" | "task" | "photo" | "note" | "submit" | "inventory"

export function StepArt({ id, lang, label }: { id: StepId; lang: Lang; label: string }) {
  return <svg viewBox="0 0 350 228" role="img" aria-label={label}>{ART[id](lang === "es")}</svg>
}
