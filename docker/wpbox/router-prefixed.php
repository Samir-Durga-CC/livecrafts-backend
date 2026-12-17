<?php
// The box's router when its site has a FIXED address with a path, like https://lc-sites.up.railway.app/site_abc
// (the site router, router/server.mjs, forwards that address to whichever sandbox runs the site now).
// WordPress then lives under /site_abc/ - as in a sub-folder install - although its files are at the root:
// a request for /site_abc/wp-admin/edit.php runs /site/wp-admin/edit.php with the path WordPress expects.
// Written over /opt/lc/router.php when the sandbox starts (src/wpbox/sandboxSite.ts), so no image rebuild is needed.
// Behind the site router the visitor asked for the router's host: links WordPress builds from the request (the
// redirect_to after a login, canonical redirects) must use that one, not the sandbox's own address.
if ( ! empty( $_SERVER['HTTP_X_FORWARDED_HOST'] ) && preg_match( '/^[a-z0-9.-]+(:\d+)?$/i', (string) $_SERVER['HTTP_X_FORWARDED_HOST'] ) ) {
	$_SERVER['HTTP_HOST'] = (string) $_SERVER['HTTP_X_FORWARDED_HOST'];
	$_SERVER['HTTPS']     = 'on';
}
$lc_uri  = (string) ( $_SERVER['REQUEST_URI'] ?? '/' );
$lc_path = rawurldecode( (string) parse_url( $lc_uri, PHP_URL_PATH ) );
$lc_url  = getenv( 'LC_BOX_URL' ) ?: ( is_readable( '/state/url' ) ? trim( (string) file_get_contents( '/state/url' ) ) : '' );
$lc_pre  = rtrim( (string) parse_url( $lc_url, PHP_URL_PATH ), '/' );

$lc_rel = $lc_path;
if ( '' !== $lc_pre && ( $lc_path === $lc_pre || 0 === strpos( $lc_path, $lc_pre . '/' ) ) ) {
	$lc_rel = substr( $lc_path, strlen( $lc_pre ) );
	if ( '' === $lc_rel ) { // /site_abc -> /site_abc/ (relative links need the slash)
		header( 'Location: ' . $lc_pre . '/' . ( strpos( $lc_uri, '?' ) !== false ? substr( $lc_uri, strpos( $lc_uri, '?' ) ) : '' ), true, 301 );
		return true;
	}
}

// php -S ignores .htaccess: keep the database, wp-config and dot-files private.
if ( preg_match( '#(/wp-content/database(/|$)|/\.[^/]|/wp-config(-sample)?\.php$|/readme\.html$|/license\.txt$)#i', $lc_rel ) ) {
	http_response_code( 403 );
	echo 'Forbidden';
	return true;
}
if ( $lc_rel === $lc_path ) {
	return false; // no prefix (health checks on 127.0.0.1, a box without a fixed address): the normal handling
}

$lc_root = rtrim( (string) $_SERVER['DOCUMENT_ROOT'], '/' );
$lc_file = $lc_root . $lc_rel;
if ( is_dir( $lc_file ) ) {
	if ( substr( $lc_rel, -1 ) !== '/' ) { // /site_abc/wp-admin -> /site_abc/wp-admin/
		header( 'Location: ' . $lc_pre . $lc_rel . '/' . ( strpos( $lc_uri, '?' ) !== false ? substr( $lc_uri, strpos( $lc_uri, '?' ) ) : '' ), true, 301 );
		return true;
	}
	$lc_file = rtrim( $lc_file, '/' ) . '/index.php';
}

if ( is_file( $lc_file ) && substr( $lc_file, -4 ) !== '.php' ) { // a static file
	$lc_types = array(
		'css' => 'text/css', 'js' => 'application/javascript', 'mjs' => 'application/javascript', 'json' => 'application/json',
		'svg' => 'image/svg+xml', 'png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'gif' => 'image/gif',
		'webp' => 'image/webp', 'avif' => 'image/avif', 'ico' => 'image/x-icon', 'woff' => 'font/woff', 'woff2' => 'font/woff2',
		'ttf' => 'font/ttf', 'otf' => 'font/otf', 'eot' => 'application/vnd.ms-fontobject', 'map' => 'application/json',
		'txt' => 'text/plain', 'xml' => 'application/xml', 'html' => 'text/html', 'mp4' => 'video/mp4', 'webm' => 'video/webm',
		'mp3' => 'audio/mpeg', 'pdf' => 'application/pdf', 'zip' => 'application/zip',
	);
	$lc_ext = strtolower( pathinfo( $lc_file, PATHINFO_EXTENSION ) );
	header( 'Content-Type: ' . ( $lc_types[ $lc_ext ] ?? ( function_exists( 'mime_content_type' ) ? ( mime_content_type( $lc_file ) ?: 'application/octet-stream' ) : 'application/octet-stream' ) ) );
	header( 'Content-Length: ' . filesize( $lc_file ) );
	header( 'Cache-Control: public, max-age=300' );
	if ( 'HEAD' !== ( $_SERVER['REQUEST_METHOD'] ?? 'GET' ) ) readfile( $lc_file );
	return true;
}

if ( ! is_file( $lc_file ) ) $lc_file = $lc_root . '/index.php'; // pretty permalinks
$_SERVER['SCRIPT_FILENAME'] = $lc_file;
$_SERVER['SCRIPT_NAME']     = $lc_pre . substr( $lc_file, strlen( $lc_root ) );
$_SERVER['PHP_SELF']        = $_SERVER['SCRIPT_NAME'];
chdir( dirname( $lc_file ) );
require $lc_file;
return true;
