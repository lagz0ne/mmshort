import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import type { BunPlugin } from "bun"

const mermanEntry = Bun.resolveSync("@mermanjs/node", process.cwd())
const requireFromMerman = createRequire(mermanEntry)
const mermanNative = requireFromMerman.resolve("@mermanjs/node-linux-x64-gnu")
const mermanRoot = dirname(dirname(mermanEntry))
const d2Entry = Bun.resolveSync("@terrastruct/d2", process.cwd())
const d2Root = dirname(d2Entry)
const d2Worker = "scripts/d2-compiled-worker.ts"
const d2WorkerReference = "./d2-compiled-worker.ts"

const mermanAssets: BunPlugin = {
  name: "merman-assets",
  setup(build) {
    build.onLoad({ filter: /@mermanjs\/node\/dist\/native-loader\.mjs$/ }, async ({ path }) => ({
      contents: (await Bun.file(path).text())
        .replace(
          'import { createRequire } from "node:module";',
          `import nativeBinding from ${JSON.stringify(mermanNative)};\nimport loaderPackageManifest from ${JSON.stringify(join(mermanRoot, "package.json"))};`
        )
        .replace('const requireFromPackage = createRequire(import.meta.url);\nconst loaderPackageManifest = requireFromPackage("../package.json");', "")
        .replace("loadPackage = requireFromPackage,", "loadPackage = () => nativeBinding,"),
      loader: "js",
    }))
    build.onLoad({ filter: /@mermanjs\/node\/dist\/transport-contract\.mjs$/ }, async ({ path }) => ({
      contents: (await Bun.file(path).text())
        .replace(
          'import { createRequire } from "node:module";',
          `import contract from ${JSON.stringify(join(dirname(path), "generated/node-wire-contract.json"))};`
        )
        .replace('const requireFromModule = createRequire(import.meta.url);\nconst contract = requireFromModule("./generated/node-wire-contract.json");', ""),
      loader: "js",
    }))
    build.onLoad({ filter: /@terrastruct\/d2\/dist\/node-esm\/index\.js$/ }, async ({ path }) => ({
      contents: `import d2Wasm from ${JSON.stringify(join(d2Root, "d2.wasm"))} with { type: "file" };\nimport wasmExec from ${JSON.stringify(join(d2Root, "wasm_exec.js"))} with { type: "file" };\n${(await Bun.file(path).text())
        .replace(
          /async function l\(e\)\{.*?\}async function h\(\)/,
          'async function l(e){let t=await w();return t.fs.readFile(e==="./wasm_exec.js"?wasmExec:d2Wasm)}async function h()'
        )
        .replace(
          /async function h\(\)\{.*?\}class m/,
          `async function h(){let e=await w(),{Worker:t}=e.worker;return new t(${JSON.stringify(d2WorkerReference)})}class m`
        )}`,
      loader: "js",
    }))
    build.onLoad({ filter: /@terrastruct\/d2\/dist\/node-esm\/worker\.js$/ }, async ({ path }) => ({
      contents: `import elkPath from ${JSON.stringify(join(d2Root, "elk.js"))} with { type: "file" };\nimport setupPath from ${JSON.stringify(join(d2Root, "setup.js"))} with { type: "file" };\n${(await Bun.file(path).text()).replace(
        'let t=w(h(import.meta.url)),o=l(g(t,"elk.js"),"utf8"),c=l(g(t,"setup.js"),"utf8");',
        'let o=l(elkPath,"utf8"),c=l(setupPath,"utf8");'
      )}`,
      loader: "js",
    }))
  },
}

const result = await Bun.build({
  entrypoints: ["scripts/compiled-server.ts", d2Worker],
  target: "bun",
  plugins: [mermanAssets],
  compile: { outfile: "dist/mmshort-server" },
})

if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}

console.log("compiled ->", result.outputs.map((output) => output.path).join(", "))
