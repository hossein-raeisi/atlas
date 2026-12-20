// Compare declarations in two Git blobs. Only expose structural facts, never examples,
// defaults, SQL values or entire source lines. This is a review aid, not a schema validator.
export function contractFormat(path) {
  if (/\.proto$/i.test(path)) return "Protobuf";
  if (/\.down\.sql$/i.test(path)) return;
  if (/\.sql$/i.test(path)) return "SQL";
  if (!/(?:^|[\/.-])lock\./.test(path) && /\.(json|ya?ml)$/i.test(path)) return "OpenAPI";
}

const methods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const required = (x) => x === true || x === "true" ? "required" : "optional";

// Common OpenAPI YAML uses indented mappings, parameter lists and small inline
// maps/lists. Reject unsupported documents instead of comparing partial parses.
function yaml(text) {
  const rows = [];
  let block = -1;
  for (let line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (block >= 0 && indent > block) continue;
    block = -1;
    line = line.trim().replace(/\s+#.*$/, "").trim();
    if (!rows.length && line === "---") continue;
    if (/^[&*!]|^<<:|:\s+[&*!]/.test(line)) throw Error("Unsupported YAML feature");
    if (/[: ]\s*[|>][-+\d]*$/.test(line)) { block = indent; line = line.replace(/[|>][-+\d]*$/, '""'); }
    if (/^-\s+[^:]+:(?:\s|$)/.test(line) && !/^-\s+\{/.test(line)) {
      rows.push([indent, "-"]);
      rows.push([indent + line.match(/^-\s+/)[0].length, line.slice(1).trim()]);
    } else rows.push([indent, line]);
  }
  const unquote = (s) => s.replace(/^(['"])(.*)\1$/, "$2");
  function pair(s) {
    const m = s.match(/^("[^"]*"|'[^']*'|[^:]+?):(?:\s*|$)(.*)$/);
    if (!m) throw Error("Expected mapping");
    return [unquote(m[1].trim()), m[2]];
  }
  function scalar(s, depth = 0) {
    if (depth > 32) throw Error("Deep YAML");
    if (!/^[{\[]/.test(s)) return unquote(s);
    const parts = [];
    let level = 0, start = 1, quote = "";
    for (let i = 1; i < s.length; i++) {
      const c = s[i];
      if (quote) { if (c === quote && s[i - 1] !== "\\") quote = ""; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === "{" || c === "[") level++;
      else if (level && (c === "}" || c === "]")) level--;
      else if (!level && (c === "," || c === "}" || c === "]")) {
        if (s.slice(start, i).trim()) parts.push(s.slice(start, i).trim());
        start = i + 1;
      }
    }
    if (start !== s.length || !/[}\]]$/.test(s)) throw Error("Unsupported inline value");
    if (s[0] === "[") return parts.map((v) => scalar(v, depth + 1));
    return Object.fromEntries(parts.map((v) => { const [k, x] = pair(v); return [k, scalar(x, depth + 1)]; }));
  }
  let i = 0;
  const list = (row) => /^-(?:\s|$)/.test(row[1]);
  function parse(indent, depth) {
    if (depth > 64) throw Error("Deep YAML");
    const seq = list(rows[i]), value = seq ? [] : Object.create(null);
    while (i < rows.length && rows[i][0] === indent && list(rows[i]) === seq) {
      const line = rows[i++][1];
      const [key, raw] = seq ? [value.length, line.slice(1).trim()] : pair(line);
      if (Object.hasOwn(value, key)) throw Error("Duplicate key");
      const child = rows[i];
      value[key] = raw ? scalar(raw) : child && (child[0] > indent || (!seq && child[0] === indent && list(child)))
        ? parse(child[0], depth + 1) : null;
    }
    return value;
  }
  const result = parse(rows[0][0], 0);
  if (i !== rows.length) throw Error("Unsupported YAML layout");
  return result;
}

function openAPI(text, add) {
  const doc = text.trimStart().startsWith("{") ? JSON.parse(text) : yaml(text);
  if (!doc?.openapi && !doc?.swagger) throw Error("Missing version");
  if (!doc.paths || typeof doc.paths !== "object" || Array.isArray(doc.paths)) throw Error("Missing paths");
  function resolve(obj) {
    if (!obj?.$ref || !obj.$ref.startsWith("#/")) return obj;
    return obj.$ref.slice(2).split("/").reduce((v, k) => v?.[k.replaceAll("~1", "/").replaceAll("~0", "~")], doc) || obj;
  }
  function type(schema) {
    const s = resolve(schema) || {};
    return [s.type || (s.properties ? "object" : s.$ref || "unspecified"), s.format, s.items && ("of " + (s.items.$ref || s.items.type || "items"))].filter(Boolean).join(" ");
  }
  for (const [path, item] of Object.entries(doc.paths || {})) {
    for (const [verb, op] of Object.entries(item || {})) {
      if (!methods.has(verb) || !op) continue;
      const name = verb.toUpperCase() + " " + path;
      add(name, "Endpoint", "operation");
      const field = (key, value, role) => add(name + " · " + key, value, role, name);
      for (const raw of [...(item.parameters || []), ...(op.parameters || [])]) {
        const p = resolve(raw);
        if (p?.name) field(p.in + " " + p.name, type(p.schema || p) + " · " + required(p.required), "request");
      }
      function body(label, value, role) {
        if (!value) return;
        const b = resolve(value);
        const content = b.schema ? { "": b } : b.content || {};
        const types = Object.keys(content);
        for (const media of types) {
          const schema = resolve(content[media]?.schema);
          const prefix = label + (media ? " " + media : "");
          field(prefix, type(schema) + (role === "request" ? " · " + required(b.required) : ""), role);
          const fields = schema?.type === "array" ? resolve(schema.items) : schema;
          for (const [k, v] of Object.entries(fields?.properties || {})) {
            const isRequired = Array.isArray(fields.required) && fields.required.includes(k);
            field(prefix + " → " + k, type(v) + " · " + required(isRequired), role);
          }
        }
      }
      body("Request", op.requestBody, "request");
      for (const [code, response] of Object.entries(op.responses || {})) {
        field("Response " + code, "Declared", "response");
        body("Response " + code, response, "response");
      }
    }
  }
}

function protobuf(text, add) {
  const code = text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  const stack = [];
  for (const [, stmt, end] of code.matchAll(/([^{};]*)([{};])/gy)) {
    if (stack.length > 64 || (end === "}" && !stack.length)) throw Error("Unsupported protobuf nesting");
    if (end === "}") { stack.pop(); continue; }
    const scope = stack.at(-1);
    const rpc = stmt.match(/^\s*rpc\s+(\w+)\s*\(([^)]+)\)\s*returns\s*\(([^)]+)\)/);
    if (scope?.kind === "service" && rpc) add(scope.name + "." + rpc[1], (rpc[2] + " → " + rpc[3]).trim().replace(/\s+/g, " "), "rpc");
    if (end === "{") {
      const m = stmt.match(/^\s*(message|service|oneof)\s+(\w+)/);
      stack.push(m ? { kind: m[1], name: (scope ? scope.name + "." : "") + m[2] } : null);
    } else if (scope?.kind === "message" || scope?.kind === "oneof") {
      const m = stmt.match(/^\s*((?:(?:repeated|required|optional)\s+)?(?:map\s*<[^>]+>|[\w.]+))\s+(\w+)\s*=\s*(\d+)/);
      if (m) add(scope.name + " #" + m[3], m[1].replace(/\s+/g, " ") + " " + m[2], "field");
    }
  }
  if (stack.length) throw Error("Unclosed protobuf declaration");
}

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

function declarations(format, text) {
  const facts = new Map();
  if (text == null) return facts;
  const read = { OpenAPI: openAPI, Protobuf: protobuf, SQL: sql }[format];
  read(text, (subject, value, role, parent, target) => {
    if (facts.size >= 12000 || subject.length > 1024 || value.length > 1024) throw Error("Declaration limits exceeded");
    if (role === "migration" && facts.has(subject)) throw Error("Ambiguous migration sequence");
    facts.set(subject, { value, role, parent, target });
  });
  return facts;
}

function impact(role, before, after) {
  if (role === "migration") return /^(DROP TABLE|DROP$|RENAME |ALTER SET NOT NULL)/.test(after || "") ? "breaking" : "review";
  if (!after) return role === "request" || role === "field" ? "review" : "breaking";
  if (role === "request" && after.endsWith("· required") && (!before || before.endsWith("· optional"))) return "breaking";
  if (!before) return /^(required |.*NOT NULL)/.test(after) ? "review" : "additive";
  if (role === "rpc") return "breaking";
  return "review";
}

// Skip a malformed pair as a unit. A failed read must never imply a mass removal.
export function compareContracts(format, before, after) {
  if (before === after) return [];
  const looksOpen = (t) => /^[ \t]*(?:["']?(?:openapi|swagger)["']?\s*:|\{\s*"(?:swagger|openapi)"\s*:)/m.test(t || "") ||
    (t?.trimStart().startsWith("{") && /"(?:openapi|swagger)"\s*:/.test(t));
  if (format === "OpenAPI" && !looksOpen(before) && !looksOpen(after)) return [];
  const old = declarations(format, before), next = declarations(format, after);
  const rows = [];
  for (const subject of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(subject), b = next.get(subject);
    if (a?.value === b?.value) continue;
    const { role, parent, target } = b || a;
    // One new or removed operation/table is one change, regardless of its field count.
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
      kind: format === "SQL" ? "schema" : format === "OpenAPI" ? "http" : "rpc",
      source: role === "migration" ? "SQL migration" : format });
  }
  return rows;
}
