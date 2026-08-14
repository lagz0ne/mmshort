import { MermanError } from "@mermanjs/node"
import { flow } from "@pumped-fn/lite"
import { rendererInputSchema } from "./contracts"
import { renderD2 } from "./d2"
import { renderMermaid } from "./mermaid"

function rendered(svg: string): { ok: true; svg: string } {
  return { ok: true, svg }
}

function rejected(message: string): { ok: false; message: string } {
  return { ok: false, message }
}

export const renderSvg = flow({
  name: "renderSvg",
  parse: (raw) => rendererInputSchema.parse(raw),
  deps: { renderD2, renderMermaid },
  factory: (ctx, { renderD2, renderMermaid }) => {
    const { source, format } = ctx.input
    const result = format === "d2" ? renderD2.exec({ input: source }) : renderMermaid.exec({ input: source })
    return result.then(rendered, (error: unknown) => {
      if (format === "mermaid" && error instanceof MermanError) return rejected(error.message)
      if (format === "d2" && error instanceof Error) return rejected(error.message)
      throw error
    })
  },
})
