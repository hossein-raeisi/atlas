// A read-only view of a commit. Use object IDs, never a checkout or a symlink target.
export function resolveCommit(git, ref) {
  const sha = git(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);
  if (!sha) throw new Error("Cannot resolve commit " + ref + ". Fetch the missing revision first.");
  return sha.toString().trim();
}

export function snapshot(git, head, exclude, languages) {
  const tree = git(["ls-tree", "--full-tree", "-rlz", head]);
  if (!tree) throw new Error("Could not list the selected commit");
  const files = [], objects = new Map(), contents = new Map();
  for (const row of tree.toString().split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t"), file = row.slice(tab + 1);
    if (exclude.some((r) => r.test(file) || r.test(file + "/"))) continue;
    files.push(file);
    const [mode, , oid, size] = row.slice(0, tab).split(/\s+/);
    // Every tracked path has a box. Only load text needed by the language readers.
    if (!mode.startsWith("100") || +size > 2 * 1024 * 1024) continue;
    if (!languages(file) && !/(^|\/)(go\.mod|Cargo\.toml|package\.json|sfdx-project\.json|[jt]sconfig[^/]*\.json)$|\.(sql|prisma)$/.test(file)) continue;
    objects.set(file, oid);
  }
  // Bound each batch even when the repository contains large generated sources.
  const entries = [...objects];
  for (let start = 0; start < entries.length; start += 128) {
    const batch = entries.slice(start, start + 128);
    const buf = git(["cat-file", "--batch"], batch.map(([, oid]) => oid + "\n").join(""));
    if (!buf) throw new Error("Cannot read the selected Git objects");
    let offset = 0;
    for (const [file, oid] of batch) {
      const end = buf.indexOf(10, offset);
      const [id, kind, size] = buf.toString("utf8", offset, end).split(" ");
      if (id !== oid || kind !== "blob") throw new Error("Missing Git blob for " + file);
      const blob = buf.subarray(end + 1, end + 1 + Number(size));
      if (!blob.includes(0)) contents.set(file, blob.toString());
      offset = end + 2 + Number(size);
    }
  }
  return { files, contents };
}
