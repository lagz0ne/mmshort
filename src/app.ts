import { scheduler } from "@pumped-fn/lite-extension-scheduler"
import { FlowFault, ParseError } from "@pumped-fn/lite"
import { app } from "@pumped-fn/pumped/app"
import { z } from "zod"
import { baseUrl, dataFile, faultSchema, ttlMinutes, type Fault } from "~/domain/contracts"

const faultStatus = { "invalid-source": 400, "not-found": 404 } satisfies Record<Fault["kind"], number>

const env = z
  .object({
    MMSHORT_BASE_URL: z.string().url().default(baseUrl.defaultValue),
    MMSHORT_TTL_MINUTES: z.coerce.number().int().nonnegative().default(ttlMinutes.defaultValue),
    MMSHORT_DATA_FILE: z.string().min(1).default(dataFile.defaultValue),
  })
  .parse(process.env)

export default app({
  tags: [
    [
      baseUrl(env.MMSHORT_BASE_URL),
      ttlMinutes(env.MMSHORT_TTL_MINUTES),
      dataFile(env.MMSHORT_DATA_FILE),
    ],
    scheduler.backend(scheduler.inProcess()),
  ],
  mapError: (error) => {
    if (error instanceof ParseError) {
      return {
        status: 400,
        body: {
          kind: "invalid-input",
          issues: error.cause instanceof z.ZodError ? z.treeifyError(error.cause) : error.message,
        },
      }
    }

    if (!(error instanceof FlowFault)) return undefined

    const fault = faultSchema.safeParse(error.fault)
    if (!fault.success) return undefined

    return { status: faultStatus[fault.data.kind], body: fault.data }
  },
})
