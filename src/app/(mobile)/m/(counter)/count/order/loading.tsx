"use client"

import { OrderClient } from "@/app/dashboard/(counter)/count/order/order-client"
import { loading } from "@/lib/counter/section-data"

/** To order on a phone with nothing loaded yet: the head and the list's shape. */
export default function Loading() {
  return <OrderClient sections={{ page: loading() }} phone />
}
