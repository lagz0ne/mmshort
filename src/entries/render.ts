import { command, entry, route } from "@pumped-fn/pumped"
import { renderDiagram } from "~/domain/flows"

export default entry({
  flow: renderDiagram,
  tags: [
    route({ method: "POST", path: "/render" }),
    command({ name: "render", description: "Render diagram source and mint a shortlink" }),
  ],
})
