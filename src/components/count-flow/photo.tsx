import type { CrewCountItem } from "@/lib/checks/count-view"

export function Photo({ item, big }: { item: CrewCountItem; big?: boolean }) {
  const cls = `ckn__photo${big ? " ckn__photo--big" : ""}`
  return item.photo ? (
    <img className={cls} src={item.photo} alt="" loading={big ? "eager" : "lazy"} />
  ) : (
    <span className={`${cls} ckn__photo--none`} aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}</span>
  )
}
