"use client"

import { loading } from "@/lib/counter/section-data"
import { OrderClient } from "./order-client"

/** To order with nothing loaded yet: the head and the page's shape. */
export default function Loading() {
  return <OrderClient sections={{ page: loading() }} />
}
