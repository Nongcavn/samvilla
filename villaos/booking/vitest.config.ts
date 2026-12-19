import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";

// Wrangler nạp *.html thành chuỗi (module Text). Ở test làm y như vậy.
export default defineConfig({
  plugins: [{
    name: "html-as-text",
    enforce: "pre",
    load(id) {
      if (id.endsWith(".html")) return `export default ${JSON.stringify(readFileSync(id, "utf8"))};`;
    },
  }],
  test: { include: ["test/**/*.test.ts"] },
});
