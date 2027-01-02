"use client";

import { useState } from "react";
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useRouter } from "next/navigation";
import {
  Section,
  Table,
  useCounterTransition,
  usePageChrome,
  useSurfaceHref,
  type Column,
} from "@/components/counter";
import type { SectionSources } from "@/lib/counter/adapters/types";
import type {
  DeskItem,
  FreeRow,
  InvoiceWeek,
  InvoicesSections,
  PastDueRow,
} from "@/lib/counter/adapters/invoices";
import type { PriceSections } from "@/lib/counter/adapters/prices";
import { answerNoCharge, confirmInvoiceStore, handlePastDue, resolveInvoiceReview, undoInvoiceStore } from "@/lib/counter/actions/invoice";
import {
  Answer,
  type ActResult,
  Freshness,
  Button,
  ButtonLink,
  ButtonRow,
  Card,
  NeedsYouItem,
  NeedsYouList,
  Notice,
  PageTabs,
  Status,
  Statuses,
  useAct,
  useLeaving,
} from "@/components/counter/ui";
import { InvoicesHead, useScoped } from "./invoices-ui";

/**
 * Invoices — This week. Invoices mostly check themselves now, so the page
 * opens on what happened in one sentence, then the short list of things that
 * still need the owner (folded shut until asked for: owner, 2026-11-03), then
 * three tabs: what came in by day, what prices did, and who was paid (#556).
 *
 * Every figure is the adapter's: the sentence, the list and the vendor bars
 * are `week` (whose worklist is `deskOf`'s, the same one the phone queue
 * cuts), and the price box is the Price monitor's own `movers`.
 */
type CounterInvoicesSections = SectionSources<
  Pick<InvoicesSections, "week">
>;
type InvoicePriceSections = SectionSources<
  Pick<PriceSections, "movers">
>;

const ASK_SUGGESTIONS = [
  "Which invoices need me, and why?",
  "What did I spend the most on this month?",
  "Which prices went up?",
];

const PRICE_COLUMNS: Column[] = [
  { key: "item", label: "Item" },
  { key: "change", label: "Usual price to now" },
  { key: "monthly", label: "What it means" },
];

const PRICE_ROWS = 5;
/** Bills that look missing, before "Show all". */
const MISSING_ROWS = 5;

export function CounterInvoicesClient({
  sub,
  sections,
  prices,
}: {
  sub: string;
  sections: CounterInvoicesSections;
  prices: InvoicePriceSections;
}) {
  usePageChrome({ leaf: "Invoices", askSuggestions: ASK_SUGGESTIONS });
  const surface = useSurfaceHref();
  const scoped = useScoped();
  const { pending } = useCounterTransition();

  // Held here and shown above the section, not in it: a save brings the section
  // fresh figures and a fresh body, folded, and the note and its Undo went with
  // the old one.
  const [notes, setNotes] = useState<Note[]>([]);
  const note = (n: Note) => setNotes((all) => [...all.slice(-2), n]);

  return (
    <>
      <InvoicesHead sub={sub} />

      <Section bare title="This week" data={sections.week} pending={pending}>
        {(w) => <Lede week={w} />}
      </Section>

      <div id="iv-needs" className="iv-needs">
        <Notes notes={notes} onClear={(x) => setNotes((all) => all.filter((y) => y !== x))} />
        <Section
          title="Needs you"
          fold="closed"
          meta={needsMeta}
          data={sections.week}
          pending={pending}
          pad={false}
        >
          {(w) => <Needs week={w} onNote={note} />}
        </Section>
      </div>

      <PageTabs
        label="Invoices views"
        tabs={[
          {
            key: "in",
            label: "What came in",
            content: (
              <div className="iv-tab">
                <Section
                  title="What came in"
                  meta={(w) => w.window}
                  data={sections.week}
                  pending={pending}
                  pad={false}
                  askAbout="what invoices came in this week"
                >
                  {(w) => <CameIn week={w} />}
                </Section>
              </div>
            ),
          },
          {
            key: "prices",
            label: "Prices that changed",
            content: (
              <div className="iv-tab">
                <Section
                  title="Prices that changed"
                  meta={() => "biggest money first"}
                  data={prices.movers}
                  pending={pending}
                  pad={false}
                  askAbout="which ingredient prices moved"
                >
                  {(m) => (
                    <>
                      <Table
                        columns={PRICE_COLUMNS}
                        rows={m.rows.slice(0, PRICE_ROWS).map((r) => ({
                          key: r.key,
                          href: r.href,
                          cells: { item: r.name, change: r.change, monthly: r.monthly },
                        }))}
                      />
                      <p className="sh-empty">
                        <Link href={surface("/dashboard/invoices/prices")}>
                          Every price that changed
                        </Link>
                      </p>
                    </>
                  )}
                </Section>
              </div>
            ),
          },
          {
            key: "paid",
            label: "Who you paid",
            content: (
              <div className="iv-tab">
                <Section
                  title="Who you paid"
                  meta={(w) => `last 30 days · ${w.vendorsTotal}`}
                  data={sections.week}
                  pending={pending}
                  pad={false}
                >
                  {(w) => (
                    <>
                      <div className="iv-bars">
                        {w.vendors.map((v) => (
                          <div className="iv-bar" key={v.name}>
                            <span className="n">{v.name}</span>
                            <span className="track" aria-hidden="true">
                              <span
                                className="fill"
                                style={{
                                  width: `${Math.round(v.share * 1000) / 10}%`,
                                }}
                              />
                            </span>
                            <span className="v">{v.amount}</span>
                          </div>
                        ))}
                      </div>
                      <p className="sh-empty">
                        <Link href={scoped("/dashboard/operations/vendors")}>
                          Every vendor
                        </Link>
                      </p>
                    </>
                  )}
                </Section>
              </div>
            ),
          },
        ]}
      />
    </>
  );
}

/**
 * The "Needs you" fold's one-line count. A plain function rather than an
 * inline `meta` arrow: React Compiler could not compile a ternary inside the
 * `|| "nothing waiting"` fallback and skipped the whole page because of it.
 */
function needsMeta(w: InvoiceWeek): string {
  const parts: string[] = []
  if (w.needs.length > 0) parts.push(`${plural(w.needs.length, "invoice")} · ${w.needsTotal}`)
  if (w.pastDue.length > 0) parts.push(plural(w.pastDue.length, "past due notice"))
  if (w.free.length > 0) parts.push(`${plural(w.free.length, "free line")} to confirm`)
  if (w.missing.length > 0) parts.push(`${plural(w.missing.length, "bill")} may be missing`)
  if (w.unlinked) parts.push(`${plural(w.unlinked.lines, "line")} to link`)
  return parts.length > 0 ? parts.join(" · ") : "nothing waiting"
}

function plural(n: number, word: string) {
  return `${n} ${n === 1 ? word : `${word}s`}`;
}

/** Opens the folded Needs you and brings it into view. */
function openNeeds() {
  const box = document.getElementById("iv-needs");
  const fold = box?.querySelector("details");
  if (fold) fold.open = true;
  box?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function Lede({ week }: { week: InvoiceWeek }) {
  const scoped = useScoped();
  return (
    <Card as="section" className="stk-head" label="This week in one sentence">
      <Answer>
        {week.lede.map((part, i) =>
          part.strong ? (
            <b key={i}>{part.text}</b>
          ) : (
            <span key={i}>{part.text}</span>
          ),
        )}
      </Answer>
      <Freshness />
      <Statuses>
        {week.pills.map((p) =>
          p.href.includes("#iv-needs") ? (
            <Status key={p.label} tone={p.tone} onClick={openNeeds}>
              {p.label}
            </Status>
          ) : (
            <Status key={p.label} tone={p.tone} href={scoped(p.href)}>
              {p.label}
            </Status>
          ),
        )}
      </Statuses>
    </Card>
  );
}

/** What the last taps did, each with its way back. */
function Notes({ notes, onClear }: { notes: Note[]; onClear: (n: Note) => void }) {
  if (notes.length === 0) return null;
  return (
    <div className="iv-notes" role="status">
      {notes.map((x, i) => (
        <Notice
          key={i}
          tone={x.tone}
          onUndo={
            x.undo
              ? () => {
                  onClear(x);
                  x.undo!();
                }
              : undefined
          }
        >
          {x.text}
        </Notice>
      ))}
    </div>
  );
}

function Needs({ week, onNote }: { week: InvoiceWeek; onNote: (n: Note) => void }) {
  const scoped = useScoped();
  const leaving = useLeaving();
  const [allMissing, setAllMissing] = useState(false);
  const [allPastDue, setAllPastDue] = useState(false);
  const pastDue = allPastDue ? week.pastDue : week.pastDue.slice(0, MISSING_ROWS);
  const missing = allMissing ? week.missing : week.missing.slice(0, MISSING_ROWS);
  if (week.needs.length === 0 && !week.unlinked && week.missing.length === 0 && week.free.length === 0 && week.pastDue.length === 0) {
    return (
      <p className="sh-empty">
        Nothing needs you. Every invoice is checked and every line is linked.
      </p>
    );
  }
  return (
    <>
      <NeedsYouList numbered>
        {week.needs.map((it, i) => (
          <Task
            key={it.key}
            n={i + 1}
            item={it}
            stores={week.stores}
            onNote={onNote}
            leaving={leaving}
          />
        ))}
        {week.unlinked ? (
          <NeedsYouItem
            what={
              <>
                Link {plural(week.unlinked.lines, "line")} so{" "}
                {week.unlinked.lines === 1 ? "it counts" : "they count"} in your
                costs
              </>
            }
            why={
              <>
                {week.unlinked.total} this week is not in your food cost. Biggest:{" "}
                {week.unlinked.top}.
              </>
            }
          >
            <ButtonRow>
              <ButtonLink variant="primary" href={scoped("/dashboard/ingredients")}>
                Link them
              </ButtonLink>
            </ButtonRow>
          </NeedsYouItem>
        ) : null}
        {pastDue.map((p) => (
          <PastDue key={`due-${p.key}`} row={p} onNote={onNote} leaving={leaving} />
        ))}
        {week.free.map((f) => (
          <Free key={f.key} row={f} onNote={onNote} leaving={leaving} />
        ))}
        {missing.map((m) => (
          <NeedsYouItem key={m.key} what={m.title} why={`${m.body} Worth asking them to send it again.`}>
            <ButtonRow>
              <ButtonLink variant="quiet" href={scoped(m.href)}>
                Open {m.vendor}
              </ButtonLink>
            </ButtonRow>
          </NeedsYouItem>
        ))}
      </NeedsYouList>
      {week.pastDue.length > MISSING_ROWS ? (
        <Button variant="quiet" aria-expanded={allPastDue} onClick={() => setAllPastDue(!allPastDue)}>
          {allPastDue ? "Show fewer" : `Show all ${week.pastDue.length} past due notices`}
        </Button>
      ) : null}
      {week.missing.length > MISSING_ROWS ? (
        <Button variant="quiet" aria-expanded={allMissing} onClick={() => setAllMissing(!allMissing)}>
          {allMissing ? "Show fewer" : `Show all ${week.missing.length} bills that may be missing`}
        </Button>
      ) : null}
    </>
  );
}

const SAVE_ERRORS: Record<string, string> = {
  "not-in-review": "was already settled, so nothing changed.",
  "not-store-only": "is held for more than its store. Open it to review.",
  "does-not-tie-out":
    "doesn't add up, so it can't be approved here. Open it to fix.",
};

type Note = { tone: "good" | "bad"; text: string; undo?: () => void };

/** The vendor emailed to say a bill is past due. The app can't know if it was paid, so the owner says. */
function PastDue({ row, onNote, leaving }: { row: PastDueRow; onNote: (note: Note) => void; leaving: ReturnType<typeof useLeaving> }) {
  const surface = useSurfaceHref();
  const { act, stateOf, doneOf, busy, error } = useAct();
  // The same bill can also be on the list for another reason, which stays.
  const key = `due-${row.key}`;
  const handled = () =>
    act<ActResult>("handled", () => handlePastDue(row.key, row.noticeAt), {
      done: "Saved",
      onDone: () => {
        leaving.keep(key);
        onNote({
          tone: "good",
          text: "Saved. It comes back only if they send another notice.",
          undo: () =>
            act<ActResult>("undo", () => handlePastDue(row.key, null), {
              onDone: () => leaving.restore(key),
              onFailed: () => onNote({ tone: "bad", text: "That could not be changed back. Open the invoice to change it." }),
            }),
        });
      },
    });
  return (
    <NeedsYouItem leaving={leaving.isLeaving(key)} what={row.title} why={row.body}>
      <ButtonRow>
        <Button variant="primary" state={stateOf("handled")} doneLabel={doneOf("handled")} disabled={busy} onClick={handled}>
          {"It's handled"}
        </Button>
        <ButtonLink variant="quiet" href={surface(row.href)}>
          Open invoice
        </ButtonLink>
      </ButtonRow>
      {error ? <Notice tone="bad">{"That didn't save. Try again, or open the invoice."}</Notice> : null}
    </NeedsYouItem>
  );
}

/** Goods at no charge: did they come, or did the vendor run out? */
function Free({ row, onNote, leaving }: { row: FreeRow; onNote: (note: Note) => void; leaving: ReturnType<typeof useLeaving> }) {
  const surface = useSurfaceHref();
  const { act, stateOf, doneOf, busy, error } = useAct();
  const say = (arrived: boolean) =>
    act<ActResult>(arrived ? "yes" : "no", () => answerNoCharge(row.invoiceId, row.key, arrived), {
      done: "Saved",
      onDone: () => {
        leaving.keep(row.key);
        onNote({
          tone: "good",
          text: arrived ? "Saved. It counts as stock that cost nothing." : "Saved. It is not counted as stock.",
          undo: () =>
            act<ActResult>("undo", () => answerNoCharge(row.invoiceId, row.key, null), {
              onDone: () => leaving.restore(row.key),
              onFailed: () => onNote({ tone: "bad", text: "That could not be changed back. Open the invoice to change it." }),
            }),
        });
      },
    });
  return (
    <NeedsYouItem leaving={leaving.isLeaving(row.key)} what={row.title} why={row.body}>
      <ButtonRow>
        <Button variant="primary" state={stateOf("yes")} doneLabel={doneOf("yes")} disabled={busy} onClick={() => say(true)}>
          Yes, free
        </Button>
        <Button state={stateOf("no")} doneLabel={doneOf("no")} disabled={busy} onClick={() => say(false)}>
          No, not delivered
        </Button>
        <ButtonLink variant="quiet" href={surface(row.href)}>
          Open invoice
        </ButtonLink>
      </ButtonRow>
      {error ? <Notice tone="bad">{"That didn't save. Try again, or open the invoice."}</Notice> : null}
    </NeedsYouItem>
  );
}

function Task({
  n,
  item,
  stores,
  onNote,
  leaving,
}: {
  n: number;
  item: DeskItem;
  stores: InvoiceWeek["stores"];
  onNote: (note: Note) => void;
  leaving: ReturnType<typeof useLeaving>;
}) {
  void n;
  const surface = useSurfaceHref();
  const router = useRouter();
  const { act, stateOf, doneOf, busy: saving } = useAct();
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const others = stores.filter((s) => s.id !== item.confirmStore?.storeId);
  const [moveTo, setMoveTo] = useState(item.pickStore ? "" : (others[0]?.id ?? ""));
  const label = `${item.vendor} #${item.number}`;

  // Approving puts the invoice into food cost, so the row waits for the save
  // before it leaves (no optimistic hide); then it slides out and the note
  // above the list offers Undo, which puts the invoice back in review.
  const save = (key: string, storeId: string, name: string) => {
    setError(null);
    act(key, () => confirmInvoiceStore(item.key, storeId), {
      done: `Saved to ${name}`,
      onDone: (saved) => {
        // A bill that had no store goes back to having none, so it can be picked again.
        const undo = () =>
          act<ActResult>("undo", () => (item.pickStore ? undoInvoiceStore(item.key) : resolveInvoiceReview(item.key, "REVIEW")), {
            onDone: () => {
              leaving.restore(item.key);
              onNote({ tone: "good", text: `${label} needs a look again.` });
              // No router.refresh(): both revalidate /dashboard/invoices and /m/invoices.
            },
            onFailed: () => onNote({ tone: "bad", text: `${label} could not be changed back. Open it to change it.` }),
          });
        if (!saved.settled) {
          // It has its store now, but something else is wrong with it too.
          onNote({ tone: "good", text: `${label} saved to ${name}. It still needs a look.`, undo });
          return;
        }
        leaving.keep(item.key);
        onNote({
          tone: "good",
          text: `${label} saved to ${name} and ${item.pickStore ? "counted" : "approved"}.`,
          undo,
        });
        // No router.refresh(): confirmInvoiceStore revalidates /dashboard/invoices and /m/invoices.
      },
      onFailed: (code) => {
        const known = SAVE_ERRORS[code];
        if (known) {
          onNote({ tone: "bad", text: `${label} ${known}` });
          // Kept: a refused save revalidates nothing, and the row is stale (moved or decided elsewhere).
          router.refresh();
        } else {
          setError("That didn't save. Try again, or open the invoice.");
        }
      },
    });
  };

  // Copies of one bill: the server sets the other aside in the same save.
  const otherCounted = item.corrected?.otherCounted === true;
  const choose = (key: "use-this" | "not-this") => {
    setError(null);
    act(key, () => resolveInvoiceReview(item.key, key === "use-this" ? "APPROVED" : "REJECTED"), {
      done: key === "use-this" ? "Counted" : otherCounted ? "Kept" : "Done",
      onDone: () => {
        leaving.keep(item.key);
        onNote({
          tone: "good",
          text:
            key === "use-this"
              ? `This copy of ${label} is counted${otherCounted ? " and the other one is set aside" : ""}.`
              : otherCounted
                ? `The first copy of ${label} stays counted.`
                : `Neither copy of ${label} is counted.`,
        });
      },
      onFailed: () => setError("That didn't save. Try again, or open the invoice."),
    });
  };

  return (
    <NeedsYouItem
      bad={item.glyph === "miss"}
      leaving={leaving.isLeaving(item.key)}
      what={
        <>
          {item.reason} {item.vendor} #{item.number}, {item.total}
        </>
      }
      why={
        <>
          {item.where} · {item.detail}
        </>
      }
    >
      {item.confirmStore ? (
        <>
          <ButtonRow>
            <Button
              variant="primary"
              state={stateOf("yes")}
              doneLabel={doneOf("yes")}
              disabled={saving}
              onClick={() =>
                save("yes", item.confirmStore!.storeId, item.confirmStore!.storeName)
              }
            >
              {`Yes, ${item.confirmStore.storeName}`}
            </Button>
            {others.length > 0 ? (
              <Button
                disabled={saving}
                onClick={() => setPicking((p) => !p)}
                aria-expanded={picking}
              >
                Different store
              </Button>
            ) : null}
            <ButtonLink variant="quiet" href={surface(item.href)}>
              Open invoice
            </ButtonLink>
          </ButtonRow>
          {picking ? (
            <div className="iv-move">
              <label htmlFor={`move-${item.key}`}>Move it to</label>
              <select
                id={`move-${item.key}`}
                value={moveTo}
                onChange={(e) => setMoveTo(e.target.value)}
              >
                {others.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <Button
                variant="primary"
                state={stateOf("move")}
                doneLabel={doneOf("move")}
                disabled={saving || !moveTo}
                onClick={() =>
                  save(
                    "move",
                    moveTo,
                    others.find((s) => s.id === moveTo)?.name ?? "that store",
                  )
                }
              >
                Move and approve
              </Button>
            </div>
          ) : null}
        </>
      ) : item.pickStore ? (
        <div className="iv-move">
          <label htmlFor={`store-${item.key}`}>Which store is it for?</label>
          <select id={`store-${item.key}`} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
            <option value="" disabled>
              Pick a store
            </option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <Button
            variant="primary"
            state={stateOf("pick")}
            doneLabel={doneOf("pick")}
            disabled={saving || !moveTo}
            onClick={() => save("pick", moveTo, stores.find((s) => s.id === moveTo)?.name ?? "that store")}
          >
            Save to this store
          </Button>
          <ButtonLink variant="quiet" href={surface(item.href)}>
            Open invoice
          </ButtonLink>
        </div>
      ) : item.corrected ? (
        <ButtonRow>
          {item.corrected.canUse ? (
            <Button
              variant="primary"
              state={stateOf("use-this")}
              doneLabel={doneOf("use-this")}
              disabled={saving}
              onClick={() => choose("use-this")}
            >
              {otherCounted ? "Count the new one" : "Count this one"}
            </Button>
          ) : null}
          <Button
            state={stateOf("not-this")}
            doneLabel={doneOf("not-this")}
            disabled={saving}
            onClick={() => choose("not-this")}
          >
            {otherCounted ? "Keep the first" : "Count neither"}
          </Button>
          <ButtonLink variant="quiet" href={surface(item.href)}>
            {item.act}
          </ButtonLink>
          <ButtonLink variant="quiet" href={surface(item.corrected.otherHref)}>
            Open the other
          </ButtonLink>
        </ButtonRow>
      ) : (
        <ButtonRow>
          <ButtonLink variant="primary" href={surface(item.href)}>
            {item.act}
          </ButtonLink>
        </ButtonRow>
      )}
      {error ? <Notice tone="bad">{error}</Notice> : null}
    </NeedsYouItem>
  );
}

function CameIn({ week }: { week: InvoiceWeek }) {
  const surface = useSurfaceHref();
  const scoped = useScoped();
  if (week.days.length === 0) {
    return <p className="sh-empty">No invoices in the last 7 days.</p>;
  }
  return (
    <>
      <div className="iv-days">
        {week.days.map((d) => (
          <div key={d.label} className="iv-day">
            <div className="iv-day__h">{d.label}</div>
            {d.rows.map((r) => (
              <Link key={r.key} href={surface(r.href)} className="iv-row">
                <span className="who">
                  <b>{r.vendor}</b>
                  <span>{r.note}</span>
                </span>
                <span className="where">{r.store}</span>
                <span className="amt">{r.total}</span>
                <Status plain tone={r.status.tone}>
                  {r.status.label}
                </Status>
              </Link>
            ))}
          </div>
        ))}
      </div>
      <p className="sh-empty">
        {week.more > 0
          ? `${plural(week.more, "more invoice")} this week · `
          : null}
        <Link href={scoped("/dashboard/invoices/all")}>See all invoices</Link>
      </p>
    </>
  );
}
