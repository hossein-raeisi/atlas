// Make a small local comparison for trying the data review controls.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "atlas-orders-"));
const repo = join(dir, "repo");
mkdirSync(repo);
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const put = (path, content) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content + "\n");
};
const commit = (message) => {
  git("add", "-A");
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD");
};
git("init", "-q");
git("config", "user.name", "Atlas Demo");
git("config", "user.email", "demo@example.org");
put("db/orders.sql", "CREATE TABLE orders (id INTEGER PRIMARY KEY, buyer_id INTEGER, region TEXT);");
put("reports/buyers.sql", "SELECT COUNT(*) AS buyers FROM orders;");
put("reports/export.js", 'export const source = "buyers.sql";');
put("web/dashboard.js", 'import { source } from "../reports/export.js";\nexport const report = source;');
const base = commit("Accept orders and publish buyer totals");
put("db/002_region.sql", "ALTER TABLE orders ALTER COLUMN region SET NOT NULL;");
const first = commit("Require a region when placing an order");
put("reports/buyers.sql", "SELECT COUNT(DISTINCT buyer_id) AS buyers FROM orders;");
put("reports/export.js", 'export const source = "buyers.sql";\nexport const destination = "regional_dashboard";');
const head = commit("Count unique buyers and export the metric to the regional dashboard");
const pair = base + ".." + head;
const notes = {
  "db/002_region.sql": "Rejects null regions on orders."
};
const reportNotes = {
  "reports/buyers.sql": "Counts distinct buyers instead of orders.",
  "reports/export.js": "Selects the regional dashboard as the export destination."
};
const data = {
  "reports/buyers.sql": [{ kind: "semantics", subject: "Buyer count", before: "One per order", after: "One per distinct, non-null buyer ID",
    effect: "Repeat buyers and anonymous orders can reduce the reported total.", related: ["reports/export.js", "web/dashboard.js"] }],
  "reports/export.js": [{ kind: "flow", subject: "Buyer report", after: "Regional dashboard destination",
    effect: "Check dashboard access before sending buyer counts.", related: ["web/dashboard.js"] }]
};
const model = {
  name: "Orders", open: ["world", "shop"],
  root: { id: "world", name: "World", kind: "world", children: [
    { id: "shop", name: "Order service", kind: "system", children: [
      { id: "store", name: "Order database", kind: "datastore", tables: true, paths: ["db/**"] },
      { id: "reports", name: "Buyer reports", summary: "Counts buyers and exports results", paths: ["reports/**"] },
      { id: "dashboard", name: "Dashboard", summary: "Displays regional metrics", paths: ["web/dashboard.js"] }
    ] }
  ] },
  links: [
    { from: "reports/buyers.sql", to: "db/orders.sql", label: "reads" },
    { from: "reports/export.js", to: "reports/buyers.sql", label: "runs" }
  ],
  changeNotes: { [pair]: { ...notes, ...reportNotes }, [first]: notes, [head]: reportNotes },
  dataChanges: { [pair]: data, [head]: data }
};
const file = join(dir, "model.json");
writeFileSync(file, JSON.stringify(model, null, 2));
const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));
execFileSync(process.execPath, [build, file, "--repo", repo, "--base", base, "--head", head, "--summary",
  "--label", "Demo PR", "--title", "Regional orders and buyer reporting",
  "--description", "Require a region in stored orders and report unique buyers on the regional dashboard.",
  ...process.argv.slice(2)], { stdio: "inherit" });
