import { randomBytes } from "node:crypto"
import { atom, flow } from "@pumped-fn/lite"
import type { Ids } from "./contracts"

export const ids = atom({
  factory: (): Ids => ({ next: () => randomBytes(3).toString("hex") }),
})

export const mintShortlink = flow({
  name: "mintShortlink",
  deps: { ids },
  factory: (_ctx, { ids }) => ids.next(),
})
