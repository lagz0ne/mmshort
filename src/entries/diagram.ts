import { entry, route } from "@pumped-fn/pumped"
import { readDiagram } from "~/domain/flows"

export default entry({
  flow: readDiagram,
  tags: [route({ method: "GET", path: "/d" })],
})
