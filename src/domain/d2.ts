import { atom, flow } from "@pumped-fn/lite"
import { D2 } from "@terrastruct/d2"
import { d2ReadySchema, d2WorkerSchema, diagramSourceSchema } from "./contracts"

export const d2Worker = atom({
  keepAlive: true,
  factory: async (ctx) => {
    const engine = new D2()
    const ready = d2ReadySchema.parse(engine).ready
    ctx.cleanup(async ({ engine: target, ready }) => {
      await ready
      await d2WorkerSchema.parse(target).worker.terminate()
    }, { engine, ready })
    await ready
    let queue = Promise.resolve()
    return {
      render: (source: string) => {
        const rendered = queue.then(async () => {
          const { diagram, renderOptions } = await engine.compile(source)
          return engine.render(diagram, renderOptions)
        })
        queue = rendered.then(
          () => undefined,
          () => undefined
        )
        return rendered
      },
    }
  },
})

export const renderD2 = flow({
  name: "renderD2",
  parse: (raw) => diagramSourceSchema.parse(raw),
  deps: { d2Worker },
  factory: (ctx, { d2Worker }) => d2Worker.render(ctx.input),
})
