import { createNodeEngine } from "@mermanjs/node"
import { atom, flow } from "@pumped-fn/lite"
import { diagramSourceSchema } from "./contracts"

export const mermaid = atom({
  keepAlive: true,
  factory: async (ctx) => {
    const engine = await createNodeEngine()
    ctx.cleanup((target) => target.dispose(), engine)
    return { render: (source: string) => engine.renderSvg(source) }
  },
})

export const renderMermaid = flow({
  name: "renderMermaid",
  parse: (raw) => diagramSourceSchema.parse(raw),
  deps: { mermaid },
  factory: (ctx, { mermaid }) => mermaid.render(ctx.input),
})
