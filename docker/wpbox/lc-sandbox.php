<?php
/**
 * Plugin Name: Livecrafts box
 * Description: Lets the Livecrafts assistant sign in with an application password on PHP's built-in web server.
 *
 * `php -S` does not give WordPress PHP_AUTH_USER/PW from the Authorization header on every route, and WordPress then
 * decides the site is behind basic auth and switches application passwords off (every REST call answers 401).
 */
if ( empty( $_SERVER['PHP_AUTH_USER'] ) ) {
	$lc_h = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
	if ( stripos( $lc_h, 'basic ' ) === 0 ) {
		$lc_p = explode( ':', (string) base64_decode( substr( $lc_h, 6 ) ), 2 );
		$_SERVER['PHP_AUTH_USER'] = $lc_p[0];
		$_SERVER['PHP_AUTH_PW']   = $lc_p[1] ?? '';
	}
}
add_filter( 'wp_is_application_passwords_available', '__return_true', 99 );
add_filter( 'wp_is_site_protected_by_basic_auth', '__return_false', 99 );

/* The site also answers on its local address (the agent's own `curl http://127.0.0.1:8080/` inside a sandbox): no redirect to the public address there. */
add_filter( 'redirect_canonical', function ( $redirect ) {
	$home = defined( 'WP_HOME' ) ? (string) wp_parse_url( WP_HOME, PHP_URL_HOST ) : '';
	return ( $home && ( $_SERVER['HTTP_HOST'] ?? '' ) !== $home && strpos( (string) ( $_SERVER['HTTP_HOST'] ?? '' ), $home ) !== 0 ) ? false : $redirect;
} );
