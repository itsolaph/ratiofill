import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

// The ticket reuses the TypeScript client in ../client/src for sizing,
// quoting and instruction encoding. The client's dependencies resolve from
// client/node_modules, and the page's own imports of the same packages are
// aliased there too, so there is exactly one copy of each and the versions
// stay pinned by client/package-lock.json. Run `npm --prefix client install`
// before building.
const fromRoot = (path) => fileURLToPath(new URL(path, import.meta.url));
const clientSrc = fromRoot("../client/src");
const clientModules = fromRoot("../client/node_modules");

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@client\//, replacement: `${clientSrc}/` },
      { find: /^@solana\/kit$/, replacement: `${clientModules}/@solana/kit` },
      { find: /^@ellipsis-labs\/rise$/, replacement: `${clientModules}/@ellipsis-labs/rise` },
    ],
  },
  server: {
    fs: { allow: [".", clientSrc, clientModules] },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      onwarn(warning, warn) {
        // @scure/base and zod place /*@__PURE__*/ comments where Rollup can't
        // use them; Rollup drops the comment and the output is unaffected.
        if (warning.code === "INVALID_ANNOTATION" && warning.id?.includes("/node_modules/")) return;
        warn(warning);
      },
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
  },
});
