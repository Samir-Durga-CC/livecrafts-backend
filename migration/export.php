<?php
// wp eval-file inside an isolated copy of the site's WordPress tree.
global $wpdb;
$root = getcwd();
$db = defined('DB_PATH') ? DB_PATH : (defined('FQDB') ? FQDB : WP_CONTENT_DIR.'/database/.ht.sqlite');
if (realpath(ABSPATH) !== realpath($root) || $root === '/site' || realpath(WP_CONTENT_DIR) !== "$root/wp-content" || realpath($db) !== "$root/wp-content/database/.ht.sqlite") WP_CLI::error('Isolation check failed');
$check = livecrafts_deploy_check();
if ($check['errors'] || $check['conflicts']) WP_CLI::error('Resolve conflicts before exporting');
if ($check['plan'] || livecrafts_files_pending()) {
    $admin = get_users(['role'=>'administrator','number'=>1]);
    if (!$admin) WP_CLI::error('Missing sandbox administrator');
    wp_set_current_user($admin[0]->ID);
    $release = livecrafts_deploy($admin[0]->ID, 'Hostinger export copy');
    if (is_wp_error($release) || empty($release['ok']) || livecrafts_deploy_check()['plan']) WP_CLI::error('Cannot apply changes to copy');
}
$tables = ['posts','postmeta','comments','commentmeta','terms','termmeta','term_taxonomy','term_relationships','links','options'];
$all = $wpdb->get_col('SHOW TABLES');
if (!$all) WP_CLI::error('No tables');
foreach ($all as $name) {
    if (strpos($name,'_wp_sqlite_')===0 || strpos($name,'sqlite_')===0) continue;
    $key = substr($name, strlen($wpdb->prefix));
    if (in_array($key, array_merge($tables,['users','usermeta','livecrafts_changes','livecrafts_snapshots','livecrafts_releases']), true)) continue;
    if (!preg_match('/^[a-zA-Z0-9_]+$/D',$name) || $wpdb->get_var("SELECT 1 FROM $name LIMIT 1") || $wpdb->last_error) WP_CLI::error('Custom plugin tables require a separate migration');
}
$zip = new ZipArchive();
if ($zip->open('../package.zip', ZipArchive::CREATE | ZipArchive::EXCL) !== true) WP_CLI::error('ZIP unavailable');
$pages = [];
foreach ($tables as $key) {
    $file = "../$key.jsonl";
    $out = fopen($file, 'xb');
    $table = $wpdb->prefix . $key;
    for ($offset=0;;$offset+=200) {
        $rows = $wpdb->get_results("SELECT * FROM $table LIMIT 200 OFFSET $offset", ARRAY_A);
        if ($wpdb->last_error) WP_CLI::error('Database read failed');
        foreach ($rows as $row) {
            if ($key === 'posts' && $row['post_type']==='page' && $row['post_status']==='publish' && !$row['post_password'])
                $pages[] = ['id'=>(int)$row['ID'],'title'=>$row['post_title']];
            $line = json_encode($row, JSON_THROW_ON_ERROR)."\n";
            if (fwrite($out,$line)!==strlen($line)) WP_CLI::error('Disk full');
        }
        if (count($rows)<200) break;
    }
    fclose($out);
    if (!$zip->addFile($file, "$key.jsonl")) WP_CLI::error('Cannot add table');
}
foreach (['plugins','themes','uploads'] as $dir) {
    $base = WP_CONTENT_DIR."/$dir";
    if (!is_dir($base)) continue;
    if (is_link($base)) WP_CLI::error('Linked content directory');
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($base, FilesystemIterator::SKIP_DOTS)) as $item) {
        $rel = substr($item->getPathname(),strlen(WP_CONTENT_DIR)+1);
        if ($item->isLink()) WP_CLI::error('Linked file');
        if (!$item->isFile() || preg_match('~^plugins/sqlite-database-integration/|^uploads/elementor/css/|(^|/)\.|^uploads/(.*/)?index\.php$~',$rel)) continue;
        if (!$zip->addFile($item->getPathname(),$rel)) WP_CLI::error('File unavailable');
    }
}
if (!$zip->close() || !$pages) WP_CLI::error('No eligible homepage or export failed');
echo 'LC_MANIFEST='.json_encode(['pages'=>$pages,'changes'=>count($check['plan']),'source'=>home_url(),'version'=>get_bloginfo('version'),'sha'=>hash_file('sha256','../package.zip')],JSON_THROW_ON_ERROR)."\n";
