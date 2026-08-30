import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const coreSource = (fileName: string) => fileURLToPath(new URL(`../../packages/core/src/${fileName}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@veda-ai/core/fixtures": coreSource("fixtures.ts"),
      "@veda-ai/core/grading": coreSource("grading.ts"),
      "@veda-ai/core/mapping": coreSource("mapping.ts"),
      "@veda-ai/core/schemas": coreSource("schemas.ts"),
      "server-only": fileURLToPath(new URL("./tests/server-only.ts", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      allowExternal: true,
      include: [
        coreSource("mapping.ts"),
        coreSource("grading.ts"),
        coreSource("schemas.ts"),
        "src/lib/api.ts",
        "src/app/api/**/*.ts",
      ],
    },
  },
});
