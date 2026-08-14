import { pumped } from "@pumped-fn/pumped"
import { defineConfig } from "vite"
import { alias } from "./alias.ts"

export default defineConfig({
  plugins: [pumped.plugin()],
  resolve: { alias },
  ssr: { external: ["@mermanjs/node", "@terrastruct/d2"] },
})
