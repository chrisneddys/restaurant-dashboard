"use client"

import { Section } from "@/components/counter"
import { loading } from "@/lib/counter/section-data"

/** Product usage' loading boundary — the four entries the client renders. */
export default function ProductUsageLoading() {
  return (
    <>
      <Section bare title="The figures" data={loading()}>
        {() => null}
      </Section>
      <Section title="Biggest gaps" data={loading()}>
        {() => null}
      </Section>
      <div className="split">
        <Section title="What to do" data={loading()}>
          {() => null}
        </Section>
        <Section title="Day by day" data={loading()}>
          {() => null}
        </Section>
      </div>
    </>
  )
}
