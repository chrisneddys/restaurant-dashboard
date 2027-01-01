import { prisma } from "@/lib/prisma"
import { loadNotBuying } from "@/lib/inventory/not-buying"

const PREP = new Set(["prep", "prepare", "slice", "dice", "chop", "cut"])
/** Words that can stand beside the item without making it a second job. */
const PLAIN = new Set(["the", "fresh", "more", "some", "all", "sliced", "diced", "chopped"])
/** All a task may go on to say and still be that one job: how much, and for when. */
const AMOUNT = new Set((
  "to up until for and bring it them a an the is are have we be full half medium large small big tray trays pan pans bin bins " +
  "bucket buckets container containers bag bags tub tubs box boxes case cases lb lbs lunch dinner service today day tomorrow"
).split(" ").flatMap(words))
/** Where a task stops naming the item and says how much. */
const HOW_MUCH = /\b(?:and bring|to|up|until|for)\b/i

function words(s: string) {
  return (s.toLowerCase().match(/[a-z]+|[&,/+]/g) ?? []).map((w) => w.replace(/oes$/, "o").replace(/([^s])s$/, "$1"))
}

/**
 * Whether a task is only the prep of an item the store is not buying for now:
 * "Prep tomato to bring it to 1.5 trays" is, "Prep tomato and onion" and "Wrap
 * the lettuce, tomatoes and pickles" are not. Anything unsure stays on the list.
 */
export function isPrepOfPaused(task: string, paused: readonly string[]): boolean {
  if (paused.length === 0) return false
  const at = task.search(HOW_MUCH)
  if (at >= 0 && !words(task.slice(at)).every((w) => AMOUNT.has(w))) return false
  const [verb, ...rest] = words(at < 0 ? task : task.slice(0, at))
  if (!PREP.has(verb)) return false
  const named = rest.filter((w) => !PLAIN.has(w))
  return paused.some((name) => {
    const item = words(name)
    return named.length === item.length && item.every((w) => named.includes(w))
  })
}

/** The tasks each checklist leaves off for that reason: template id to task ids. One read while nothing is paused. */
export async function skippedTasks(storeIds: string[]): Promise<Map<string, Set<string>>> {
  const notBuying = await loadNotBuying({ storeIds })
  const out = new Map<string, Set<string>>()
  const stores = storeIds.filter((id) => notBuying.names(id).length > 0)
  if (stores.length === 0) return out
  const tasks = await prisma.checkItem.findMany({
    where: { section: { enabled: true, template: { storeId: { in: stores } } } },
    select: { id: true, textEn: true, section: { select: { template: { select: { id: true, storeId: true } } } } },
  })
  for (const t of tasks) {
    const { id, storeId } = t.section.template
    if (isPrepOfPaused(t.textEn, notBuying.names(storeId))) out.set(id, (out.get(id) ?? new Set<string>()).add(t.id))
  }
  return out
}
