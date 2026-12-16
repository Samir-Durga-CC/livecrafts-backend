import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The plugins baked into every WordPress box (docker/wpbox/plugins.txt): installed and active before a box starts, in the
 * local Docker image and in the Railway sandbox image alike. Versions are pinned, so a new version is a new image.
 */
export interface BakedPlugin { slug: string; version: string; url: string }

const LIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docker/wpbox/plugins.txt");
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;
const VERSION = /^[0-9][0-9A-Za-z.\-]{0,30}$/;

export function bakedPlugins(file = LIST): BakedPlugin[] {
  return fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
    const [slug, version] = l.split(/\s+/);
    if (!SLUG.test(slug ?? "") || !VERSION.test(version ?? "")) throw new Error(`plugins.txt: "${l}" is not "<slug> <version>"`);
    return { slug, version, url: `https://downloads.wordpress.org/plugin/${slug}.${version}.zip` };
  });
}
