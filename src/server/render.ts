import { route } from "@pumped-fn/pumped/meta"

export { renderDiagram as default } from "~/domain/flows"

export const meta = route({ method: "POST", path: "/render" })
