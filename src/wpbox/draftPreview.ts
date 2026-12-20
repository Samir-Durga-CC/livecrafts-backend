import { randomBytes } from "node:crypto";
import type { Site } from "../types.js";
import { RUN_AS_LC, shQuote } from "../shellSandbox/index.js";

// Installed on demand so existing saved boxes can serve previews too.
// The random grant maps to exactly one unprotected sandbox page. No login cookie.
const reader = `<?php
defined('ABSPATH') || exit;
add_action('pre_get_posts', function ($q) {
    if (is_admin() || !$q->is_main_query() || !$q->is_page() || $q->is_feed()) return;
    $key = $_GET['lc_page_view'] ?? '';
    if (!is_string($key) || !preg_match('/^[a-f0-9]{48}$/D', $key)) return;
    $id = (int) get_transient('lc_page_' . hash('sha256', $key));
    if (!$id || (int) $q->get('page_id') !== $id) return;
    $post = get_post($id);
    if (!$post || $post->post_type !== 'page' || $post->post_status !== 'draft' || $post->post_password !== '') return;
    $q->set('post_status', 'draft');
    add_filter('posts_results', function ($rows, $query) use ($q, $id) {
        if ($query !== $q) return $rows;
        if (count($rows) !== 1 || (int) $rows[0]->ID !== $id) return [];
        // Only the in-memory result for this request. Never write the post.
        $page = clone $rows[0];
        $page->post_status = 'publish';
        return [$page];
    }, 10, 2);
    add_filter('redirect_canonical', '__return_false');
    add_action('template_redirect', function () use ($id) {
        if (get_queried_object_id() !== $id || is_404()) return;
        nocache_headers();
        header('Referrer-Policy: no-referrer');
        header('X-Robots-Tag: noindex, nofollow');
        header('X-LC-Page: ' . $id);
    }, 0);
});
`;

export async function sandboxPreview(site: Site, id: number) {
  if (!site.build?.sandboxId?.startsWith("wprw:") || !Number.isSafeInteger(id) || id < 1) return;
  const { siteBox } = await import("../opencode/sandboxHost.js");
  const box = await siteBox(site.id);
  if (!box) return;
  const key = randomBytes(24).toString("hex");
  const script = `$p = get_post(${id});
if (!$p || $p->post_type !== "page" || $p->post_password !== "" || $p->post_status !== "draft") return;
$file = WPMU_PLUGIN_DIR . "/lc-page-view.php";
if (!wp_mkdir_p(WPMU_PLUGIN_DIR)) return;
$tmp = tempnam(WPMU_PLUGIN_DIR, "lc-view");
if (!$tmp || !file_put_contents($tmp, base64_decode("${Buffer.from(reader).toString("base64")}")) || !rename($tmp, $file)) return;
if (set_transient("lc_page_" . hash("sha256", "${key}"), ${id}, DAY_IN_SECONDS)) echo "GRANTED";`;
  const r = await box.provider.exec(box.sandboxId, `${RUN_AS_LC} lc-wp wp eval ${shQuote(script)}`, 15);
  if (!r.stdout.includes("GRANTED")) return;
  const url = new URL(site.url.replace(/\/+$/, "") + "/");
  url.searchParams.set("page_id", String(id));
  url.searchParams.set("lc_page_view", key);
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(12000) });
  await response.body?.cancel();
  if (response.status === 200 && response.headers.get("x-lc-page") === String(id)) return url.href;
}
