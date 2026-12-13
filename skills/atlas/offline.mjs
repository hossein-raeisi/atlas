// Cache only the same public layout engine as the web viewer. No repository data is sent.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const version = "0.9.3";
const dir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "atlas", "elkjs-" + version);

async function asset(name, digest) {
  const dest = path.join(dir, path.basename(name));
  const valid = (buf) => createHash("sha256").update(buf).digest("hex") === digest;
  try {
    const buf = await fs.readFile(dest);
    if (valid(buf)) return buf.toString();
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  const url = `https://cdn.jsdelivr.net/npm/elkjs@${version}/${name}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Cannot cache ${url}: HTTP ${response.status}`);
  const buf = Buffer.from(await response.arrayBuffer());
  if (!valid(buf)) throw new Error("Unexpected checksum for " + name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(dest, buf);
  return buf.toString();
}

export async function offlineViewer(template) {
  const [elk, license] = await Promise.all([
    asset("lib/elk.bundled.js", "b0745abd7f23cd91690a1587e377edbe19fd7233c783300290936720546216d4"),
    asset("LICENSE.md", "89591d4578fb1ebd91501312a3d25f021bd865a2e436641c1cf7b1bc7e3c1617"),
  ]);
  const notice = `elkjs ${version} • https://github.com/kieler/elkjs • https://github.com/eclipse-elk/elk\n${license}`;
  return template.replace(/^<link [^>]*fonts\.googleapis\.com[^>]*>$/gm, "")
    .replace(/<script src="[^"]+elk\.bundled\.js"><\/script>/, () =>
      `<!-- ${notice.replaceAll("--", "- -")} -->\n<script>${elk}</script>`);
}
