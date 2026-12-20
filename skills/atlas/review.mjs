// Attach contract changes and evidence-based analysis to the existing file records.
// A net comparison is read directly. Replaying commits would retain reverted edits.
import { contractFormat, compareContracts } from "./contracts.mjs";

const limits = { file: 2 * 1024 * 1024, total: 48 * 1024 * 1024, perFile: 100, rows: 2500 };

// Look up object sizes first, then read just the bounded set of unique blobs.
// The comparison takes priority over its commits when a budget is exhausted.
function readBlobs(git, refs) {
  const objects = new Map(), contents = new Map();
  if (!refs.size) return contents;
  const info = git(["cat-file", "--batch-check"], [...refs].join("\n") + "\n");
  if (!info) return contents;
  const lines = info.toString().split("\n");
  let i = 0, budget = limits.total;
  for (const ref of refs) {
    const [oid, type, size] = (lines[i++] || "").split(" ");
    if (type !== "blob" || +size > limits.file) continue;
    if (!objects.has(oid)) {
      if (+size > budget) continue;
      objects.set(oid, []);
      budget -= +size;
    }
    objects.get(oid).push(ref);
  }
  if (!objects.size) return contents;
  const data = git(["cat-file", "--batch"], [...objects.keys()].join("\n") + "\n");
  if (!data) return contents;
  let offset = 0;
  for (const [oid, names] of objects) {
    const end = data.indexOf(10, offset);
    const [id, type, size] = data.toString("utf8", offset, end).split(" ");
    if (id !== oid || type !== "blob") break;
    const text = data.toString("utf8", end + 1, end + 1 + Number(size));
    for (const name of names) contents.set(name, text);
    offset = end + 2 + Number(size);
  }
  return contents;
}

// A changed assertion or runbook can explain an impact, but doesn't create it.
// Check the path for cached findings as well as newly detected SQL declarations.
// An explicit role handles unusual layouts, e.g. deployed SQL under docs/.
function productionData(path, roles) {
  if (roles?.[path] === "production") return true;
  if (roles?.[path] === "support") return false;
  const name = path.split("/").at(-1);
  if (/\.(?:mdx?|markdown|rst|adoc)$/i.test(name) || /^(?:readme|changelog)(?:\.|$)/i.test(name)) return false;
  if (/(?:^|\/)(?:docs?|documentation|tests?|__tests__|testdata|fixtures?|__fixtures__|specs?|e2e|smoke-tests?)\//i.test(path)) return false;
  if (/^(?:test|spec)[_.-]|[._-](?:test|spec)(?:\.|$)|(?:Test|Tests|Spec)\.(?:java|kt|groovy|cs)$/.test(name)) return false;
  if (/^(?:verify|checks?|smoke)(?:[._-]|$)/i.test(name) &&
      (/(?:^|\/)(?:local|ci|testing|verification)\//i.test(path) || /\.(?:sh|bash|ps1)$/i.test(name))) return false;
  return true;
}

const kinds = { apiChanges: ["http", "rpc", "api"], dataChanges: ["schema", "flow", "semantics"] };
function annotation(row, key, nodes, clean) {
  if (!row || !kinds[key].includes(row.kind)) return;
  const subject = clean(row.subject), before = clean(row.before), after = clean(row.after);
  if (!subject || (!before && !after) || before === after) return;
  const related = Array.isArray(row.related) ? [...new Set(row.related.filter((p) =>
    typeof p === "string" && nodes.has("f:" + p)))].slice(0, 12) : [];
  // Explicit schema notes can also identify an exact mapped table or column.
  const pair = row.kind === "schema" && subject.match(/^(\w+)(?:\.(\w+))?$/);
  const schema = pair && nodes.get("t:" + pair[1])?.kind === "table" ?
    { table: pair[1], column: pair[2], status: !before ? "A" : !after ? "D" : "M" } : undefined;
  return { subject, before, after, kind: row.kind, source: "Analysis", ...(schema && { schema }),
    impact: ["breaking", "additive"].includes(row.impact) ? row.impact : "review",
    effect: clean(row.effect), related };
}

export function attachReview({ history, git, model, nodes, redact, noDiffs }) {
  const refs = new Set(), jobs = [];
  const revisions = [history.comparison, ...history.commits.slice().reverse()];
  for (const c of revisions) {
    const key = c === history.comparison ? c.base + ".." + c.head : c.h;
    for (const f of c.files) {
      if (f.binary) continue;
      const data = productionData(f.p, model.dataRoles);
      const candidate = !noDiffs && contractFormat(f.p);
      const format = candidate === "SQL" && !data ? null : candidate;
      const before = f.st !== "A" && c.base + ":" + (f.from || f.p);
      const after = f.st !== "D" && c.head + ":" + f.p;
      if (format) for (const ref of [before, after]) if (ref) refs.add(ref);
      jobs.push({ c, f, key, data, format, before, after });
    }
  }
  const blobs = readBlobs(git, refs);
  const clean = (s) => typeof s === "string" && s.trim() ? redact(s.trim()).slice(0, 280) : undefined;
  let remaining = limits.rows;
  for (const { c, f, key, data, format, before, after } of jobs) {
    const rows = [];
    if (format && remaining) {
      try {
        if ((before && !blobs.has(before)) || (after && !blobs.has(after))) throw Error("Missing blob");
        for (const r of compareContracts(format, blobs.get(before), blobs.get(after))) {
          if (r.schema) for (const key of ["table", "column", "type"]) r.schema[key] = clean(r.schema[key]);
          for (const col of r.schema?.removedColumns || []) {
            col.n = clean(col.n);
            col.t = clean(col.t);
          }
          rows.push({ ...r, subject: clean(r.subject), before: clean(r.before), after: clean(r.after) });
          if (rows.length > limits.perFile) break;
        }
      } catch { c.reviewPartial = true; }
    }
    for (const name of Object.keys(kinds)) {
      if (name === "dataChanges" && !data) continue;
      const entries = model[name]?.[key]?.[f.p];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const row = annotation(entry, name, nodes, clean);
        if (!row) continue;
        // A mapped subject such as orders.id can also be written as public.orders.id in SQL.
        const existing = rows.find((r) => r.kind === row.kind && (r.subject === row.subject ||
          (row.schema?.column && r.schema?.column === row.schema.column && r.schema.table === row.schema.table)));
        if (existing) Object.assign(existing, { effect: row.effect, related: row.related });
        else rows.push(row);
        if (rows.length > limits.perFile) break;
      }
    }
    if ((!remaining && format) || rows.length > Math.min(remaining, limits.perFile)) c.reviewPartial = true;
    if (rows.length && remaining) {
      f.review = rows.slice(0, Math.min(remaining, limits.perFile));
      remaining -= f.review.length;
    }
  }
  history.reviewMode = noDiffs ? "notes" : "contracts";
}
