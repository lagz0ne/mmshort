import { defineConfig } from "@pumped-fn/pumped"
import { alias } from "./alias.ts"

export default defineConfig({
  vite: {
    resolve: { alias },
    ssr: { external: ["@mermanjs/node", "@terrastruct/d2"] },
  },
})
