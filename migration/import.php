<?php
// Executed only by the SSH deployment process via wp eval-file --skip-plugins --skip-themes.
global $wpdb;
[$mode,$url,$home] = $args;
$home = (int)$home;
$admin = get_users(['role'=>'administrator','number'=>1]);
if (get_option('lc_migration_id') || defined('WP_HOME') || defined('WP_SITEURL')) WP_CLI::error('Destination is not a new, dedicated installation');
foreach ($wpdb->get_col('SHOW TABLES') as $table) {
    if (strpos($table,$wpdb->prefix)!==0) WP_CLI::error('A dedicated database is required');
}
if ($wpdb->last_error) WP_CLI::error('Cannot inspect the database');
if (is_multisite() || !$admin || get_option('home')!==$url || get_option('siteurl')!==$url ||
    !preg_match('/^[a-zA-Z0-9_]+$/D',$wpdb->prefix) || realpath(WP_CONTENT_DIR)!==realpath(ABSPATH.'wp-content') ||
    is_link(ABSPATH.'wp-content') || file_exists(WP_CONTENT_DIR.'/db.php')) WP_CLI::error('Unsupported target');
if ($wpdb->get_var("SELECT COUNT(*) FROM {$wpdb->posts} WHERE post_status NOT IN ('trash','auto-draft') AND post_type NOT IN ('revision','wp_global_styles','wp_navigation') AND NOT (ID IN (1,2,3) AND post_name IN ('hello-world','sample-page','privacy-policy'))") || $wpdb->last_error || count_users()['total_users']!==1) WP_CLI::error('Destination must be a fresh installation');
if ($mode==='check') { echo "LC_READY\n"; return; }
if ($mode!=='import' || $home<1) WP_CLI::error('Invalid approval');
$zip = new ZipArchive();
if ($zip->open(dirname($args[3]).'/package.zip')!==true) WP_CLI::error('Cannot open package');
$tables = ['posts','postmeta','comments','commentmeta','terms','termmeta','term_taxonomy','term_relationships','links','options'];
$staged = dirname($args[3]).'/new';
if (!mkdir($staged,0755)) WP_CLI::error('Cannot prepare files');
$total = 0;
for ($i=0;$i<$zip->numFiles;$i++) {
    $entry = $zip->statIndex($i);
    $path = $entry['name'];
    $total += $entry['size'];
    if ($total>1024*1024*1024) WP_CLI::error('Expanded package too large');
    if (in_array($path,array_map(fn($t)=>$t.'.jsonl',$tables),true)) continue;
    if (!preg_match('~^(plugins|themes|uploads)/~',$path) || preg_match('~(^|/)\.|[\\\\:\x00-\x1f]~',$path)
        || (strpos($path,'uploads/')===0 && preg_match('/\.(php\d*|phtml|phar|cgi|pl|sh)(\.|$)/i',$path))) WP_CLI::error('Unsupported file');
    $dest = "$staged/$path";
    if (!is_dir(dirname($dest)) && !mkdir(dirname($dest),0755,true)) WP_CLI::error('Cannot stage folder');
    $in = $zip->getStream($path);
    $out = fopen($dest,'xb');
    if (!$in || !$out || stream_copy_to_stream($in,$out)!==$entry['size']) WP_CLI::error('Cannot stage file');
    fclose($in); fclose($out);
}
foreach (['themes','plugins','uploads'] as $dir) {
    $target = WP_CONTENT_DIR."/$dir";
    if (is_link($target) || (is_dir($target) && !rename($target,dirname($args[3])."/old-$dir"))) WP_CLI::error('Cannot swap content');
    if (is_dir("$staged/$dir") && !rename("$staged/$dir",$target)) WP_CLI::error('Cannot install files');
}
$plugins = [];
foreach ($tables as $key) {
    $table = $wpdb->prefix.$key;
    $in = $zip->getStream("$key.jsonl");
    if (!$in) WP_CLI::error('Missing database table');
    if ($key!=='options' && $wpdb->query("DELETE FROM $table")===false) WP_CLI::error('Cannot initialize table');
    while (($line=fgets($in))!==false) {
        $row = json_decode($line,true,512,JSON_THROW_ON_ERROR);
        if (!is_array($row)) WP_CLI::error('Invalid row');
        foreach ($row as $field=>$value) if (!preg_match('/^\w+$/D',$field) || !(is_scalar($value)||is_null($value))) WP_CLI::error('Invalid field');
        if ($key==='options') {
            $name = $row['option_name'];
            if ($name==='active_plugins') {
                $active = unserialize($row['option_value'],['allowed_classes'=>false]);
                if (!is_array($active)) WP_CLI::error('Invalid active plugins');
                foreach ($active as $plugin) {
                    if (strpos($plugin,'sqlite-database-integration/')===0) continue;
                    if (validate_file($plugin)!==0 || !is_file(WP_PLUGIN_DIR.'/'.$plugin)) WP_CLI::error('Missing plugin');
                    $plugins[]=$plugin;
                }
            }
            if (preg_match('/^(_|livecrafts|lc_|sqlite|.*user_roles$|siteurl$|home$|admin_email|new_admin_email|users_can_register|default_role|db_version|initial_db_version|cron$|rewrite_rules|upload_path|upload_url_path|active_plugins$|recently_activated|uninstall_plugins|auto_update|mailserver|application_password|auth_|.*(secret|token|password|api_key|license_key))/i',$name)) continue;
            unset($row['option_id']);
        }
        if ($key==='posts') $row['post_author']=$admin[0]->ID;
        if ($key==='comments') $row['user_id']=0;
        if ($wpdb->replace($table,$row)===false) WP_CLI::error('Database row rejected');
    }
    fclose($in);
}
$zip->close();
wp_cache_flush();
$front = get_post($home);
if (!$front || $front->post_type!=='page' || $front->post_status!=='publish' || $front->post_password!=='') WP_CLI::error('Homepage invalid');
update_option('page_on_front',$home);
update_option('show_on_front','page');
update_option('page_for_posts',0);
update_option('active_plugins',$plugins);
update_option('lc_migration_id',basename(dirname($args[3])));
echo "LC_IMPORTED\n";
