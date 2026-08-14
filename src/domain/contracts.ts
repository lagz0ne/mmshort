import { Worker } from "node:worker_threads"
import { tag } from "@pumped-fn/lite"
import { z } from "zod"

export const diagramFormatSchema = z.enum(["mermaid", "d2"])

export const diagramSourceSchema = z.string().trim().min(1)

export const diagramSchema = z.object({
  shortlink: z.string().min(1),
  version: z.number().int().positive(),
  format: diagramFormatSchema,
  source: z.string().min(1),
  svg: z.string().min(1),
  createdAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
})

export const diagramDraftSchema = diagramSchema.omit({ version: true })

export const diagramsSchema = z.array(diagramSchema)

export const optionalDiagramSchema = z.union([diagramSchema, z.null().transform(() => undefined)])

export const d2ReadySchema = z.object({ ready: z.instanceof(Promise) })

export const d2WorkerSchema = z.object({ worker: z.instanceof(Worker) })

export const diagramIdentitiesSchema = z.array(
  z.object({
    shortlink: z.string().min(1),
    version: z.number().int().positive(),
  })
)

export const renderInputSchema = z.object({
  source: diagramSourceSchema,
  format: diagramFormatSchema.optional(),
  shortlink: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "shortlink must be lowercase alphanumeric or dashes")
    .optional(),
})

export const rendererInputSchema = z.object({
  source: diagramSourceSchema,
  format: diagramFormatSchema,
})

export const readInputSchema = z.object({
  s: z.string().min(1),
  v: z.coerce.number().int().positive().optional(),
})

export const storedDiagramInputSchema = z.object({
  shortlink: z.string().min(1),
  version: z.number().int().positive().optional(),
})

export const expiryInputSchema = z.coerce.date()

export const faultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invalid-source"), message: z.string() }),
  z.object({
    kind: z.literal("not-found"),
    shortlink: z.string(),
    version: z.number().int().positive().optional(),
  }),
])

export type Diagram = z.infer<typeof diagramSchema>
export type DiagramDraft = z.infer<typeof diagramDraftSchema>
export type DiagramFormat = z.infer<typeof diagramFormatSchema>
export type Fault = z.infer<typeof faultSchema>

export interface Ids {
  next(): string
}

export const clock = tag({ label: "mmshort.clock", default: { now: () => new Date() } })
export const baseUrl = tag({ label: "mmshort.baseUrl", default: "http://localhost:5173" })
export const ttlMinutes = tag({ label: "mmshort.ttlMinutes", default: 60 })
export const dataFile = tag({ label: "mmshort.dataFile", default: ".data/diagrams.sqlite" })
