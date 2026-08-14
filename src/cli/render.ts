import { command } from "@pumped-fn/pumped/meta"

export { renderDiagram as default } from "~/domain/flows"

export const meta = command({ name: "render", description: "Render mermaid source and mint a shortlink" })
