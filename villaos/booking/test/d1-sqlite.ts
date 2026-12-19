// Giả lập Cloudflare D1 bằng node:sqlite để chạy test/dev không cần tài khoản Cloudflare.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { D1Like, D1Stmt } from "../src/types";

export function makeD1(): D1Like & { raw: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE organization (id TEXT PRIMARY KEY, name TEXT);");
  db.exec(readFileSync(fileURLToPath(new URL("../../migrations/0002_booking.sql", import.meta.url)), "utf8"));
  const norm = (v: unknown[]) => v.map((x) => (x === undefined ? null : typeof x === "boolean" ? Number(x) : x)) as never[];
  const stmt = (sql: string, vals: unknown[] = []): D1Stmt & { exec(): { changes: number } } => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    first: async <T>() => ((db.prepare(sql).get(...norm(vals)) as T) ?? null),
    all: async <T>() => ({ results: db.prepare(sql).all(...norm(vals)) as T[] }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...norm(vals)).changes) } }),
    exec: () => ({ changes: Number(db.prepare(sql).run(...norm(vals)).changes) }),
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        const out = (stmts as ReturnType<typeof stmt>[]).map((s) => ({ meta: s.exec() }));
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
