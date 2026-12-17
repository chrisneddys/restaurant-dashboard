"use client"

import { useParams } from "next/navigation"
import { loading } from "@/lib/counter/section-data"
import { StoreClient } from "@/app/dashboard/(counter)/count/store/store-client"

/** One store with nothing loaded yet: the chips, the banner with the store's name, and the list's rows held. */
export default function Loading() {
  const { storeId } = useParams<{ storeId: string }>()
  return <StoreClient storeId={storeId} sections={{ head: loading(), week: loading() }} />
}
