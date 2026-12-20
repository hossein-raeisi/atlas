// Compare SQL declarations in two Git blobs. Keep structural facts only.
// Do not include defaults, literals or whole statements in the review.
// Split lists outside parenthesized types, constraints and function arguments.
function sqlParts(s) {
  let depth = 0, start = 0;
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    if (s[i] === ")") depth--;
    if (!depth && s[i] === ",") { parts.push(s.slice(start, i).trim()); start = i + 1; }
  }
  if (depth) throw Error("Unbalanced SQL");
  parts.push(s.slice(start).trim());
  return parts;
}

function sql(text, add) {
  // Strip literals and comments before reading DDL. Migration entries describe
  // edits to instructions, not the state of any deployed database.
  // In combined up/down migrations only review the forward instructions.
  const forward = text.split(/^[ \t]*--[ \t]*(?:\+(?:goose|migrate)\s+|migrate:|\+atlas\s+)down\b/im, 1)[0];
  const code = forward.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, " ").replace(/["`]/g, "");
  for (const raw of code.split(";")) {
    const stmt = raw.trim().replace(/\s+/g, " ");
    const table = stmt.match(/^CREATE TABLE (?:IF NOT EXISTS )?([\w.]+)\s*\((.*)\)/i);
    if (table) {
      const name = table[1];
      const columns = [];
      add(name, "Table", "table", null, { table: name, columns });
      for (const col of sqlParts(table[2])) {
        const m = col.trim().match(/^(\w+)\s+([\w.]+(?:\s*\([\d, ]+\))?(?:\[\])?)/);
        if (!m || /^(constraint|foreign|primary|unique|check|key|index)$/i.test(m[1])) continue;
        const flags = col.match(/\b(?:NOT NULL|PRIMARY KEY|UNIQUE|REFERENCES [\w.]+)\b/ig) || [];
        columns.push({ n: m[1], t: m[2].toLowerCase(), k: /primary key/i.test(col) ? "pk" : /references /i.test(col) ? "fk" : "" });
        add(name + "." + m[1], [m[2], ...flags].join(" ").toUpperCase(), "column", name, { table: name, column: m[1] });
      }
      continue;
    }
    const alter = stmt.match(/^ALTER TABLE (?:IF EXISTS )?([\w.]+) (.+)$/i);
    if (alter) {
      for (const action of sqlParts(alter[2])) {
        const constraint = action.match(/^(ADD|DROP) CONSTRAINT (?:IF EXISTS )?(\w+)/i);
        if (constraint) {
          add(alter[1] + "." + constraint[2], constraint[1].toUpperCase() + " CONSTRAINT", "migration", null, { table: alter[1] });
          continue;
        }
        const m = action.match(/^(ADD|DROP|RENAME|ALTER) (?:COLUMN )?(?:IF (?:NOT )?EXISTS )?(\w+)\b(.*)$/i);
        if (!m || /^(CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|TO|INDEX|KEY|PARTITION)$/i.test(m[2])) continue;
        const spec = m[3].trim().match(/^(?:SET NOT NULL|DROP NOT NULL|DROP DEFAULT|SET DEFAULT|TO \w+|(?:TYPE )?[\w.]+(?:\([\d, ]+\))?)(?: NOT NULL)?/i);
        const value = m[1].toUpperCase() + (spec ? " " + spec[0].toUpperCase() : "");
        const op = m[1].toUpperCase();
        const rename = op === "RENAME" && m[3].match(/^ TO (\w+)/i);
        const type = op === "ADD" ? spec?.[0].replace(/ NOT NULL$/i, "") : m[3].match(/^ TYPE ([\w.]+(?:\([\d, ]+\))?)/i)?.[1];
        add(alter[1] + "." + m[2], value, "migration", null, {
          table: alter[1], column: m[2], op, type: type || undefined, rename: rename?.[1]
        });
      }
    }
    const ddl = stmt.match(/^(DROP TABLE|CREATE UNIQUE INDEX|CREATE INDEX|DROP INDEX) (?:IF (?:NOT )?EXISTS )?([\w.]+)(?: ON ([\w.]+)\s*\(([\w, ]+)\))?/i);
    if (ddl) add(ddl[2], ddl[1].toUpperCase() + (ddl[3] ? " ON " + ddl[3] + " (" + ddl[4] + ")" : ""), "migration", null,
      ddl[3] ? { table: ddl[3] } : /^DROP TABLE$/i.test(ddl[1]) ? { table: ddl[2], op: "DROP" } : undefined);
  }
}

// Keep the map and review on the same SQL reader. Only apply column operations
// to known tables. Atlas maps the unqualified name, just like CREATE TABLE.
export function columnMigrations(text) {
  const changes = [];
  sql(text, (_key, _value, _role, _parent, target) => {
    if (target?.column && target.op) changes.push({ ...target, table: target.table.split(".").at(-1) });
  });
  return changes;
}

function declarations(text) {
  const facts = new Map();
  if (text == null) return facts;
  sql(text, (subject, value, role, parent, target) => {
    if (facts.size >= 12000 || subject.length > 1024 || value.length > 1024) throw Error("Declaration limits exceeded");
    if (role === "migration" && facts.has(subject)) throw Error("Ambiguous migration sequence");
    facts.set(subject, { value, role, parent, target });
  });
  return facts;
}

function impact(role, before, after) {
  if (role === "migration") return /^(DROP TABLE|DROP$|RENAME |ALTER SET NOT NULL)/.test(after || "") ? "breaking" : "review";
  if (!after) return "breaking";
  if (!before) return /NOT NULL/.test(after) ? "review" : "additive";
  return "review";
}

// Skip a malformed pair as a unit. A failed read must never imply a mass removal.
export function compareSql(before, after) {
  if (before === after) return [];
  const old = declarations(before), next = declarations(after);
  const rows = [];
  for (const subject of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(subject), b = next.get(subject);
    if (a?.value === b?.value) continue;
    const { role, parent, target } = b || a;
    // One new or removed table is one change, regardless of its column count.
    if (parent && (!old.has(parent) || !next.has(parent))) continue;
    let schema;
    if (target) {
      let status = !a ? "A" : !b ? "D" : "M";
      if (role === "migration") {
        status = !a && target.op === "ADD" ? "A" : b && target.op === "DROP" ? "D" : "M";
      }
      schema = { table: target.table.split(".").at(-1), column: target.rename || target.column, status,
        type: target.type || (role === "column" ? (b || a).value : undefined) };
      // Preserve the base declaration as one finding, even when the file itself disappeared.
      if (role === "table" && !b) schema.removedColumns = target.columns;
    }
    rows.push({ subject, before: a?.value, after: b?.value, ...(schema && { schema }), impact: impact(role, a?.value, b?.value),
      kind: "schema", source: role === "migration" ? "SQL migration" : "SQL" });
  }
  return rows;
}
