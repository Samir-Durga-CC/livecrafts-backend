<?php
// php -S ignores .htaccess: keep the database, wp-config and dot-files private. Everything else: normal handling.
$p = rawurldecode( (string) parse_url( $_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH ) );
if ( preg_match( '#(/wp-content/database(/|$)|/\.[^/]|/wp-config(-sample)?\.php$|/readme\.html$|/license\.txt$)#i', $p ) ) {
	http_response_code( 403 );
	echo 'Forbidden';
	return true;
}
return false;
