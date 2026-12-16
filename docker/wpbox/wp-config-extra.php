// ---- Livecrafts box ----
// The site's address: LC_BOX_URL when the host knows it (a sandbox's public https address), else whatever address the page
// is opened on (127.0.0.1:PORT, localhost:PORT), so one image fits every port and every sandbox.
$lc_proto = ( $_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '' ) === 'https' ? 'https' : 'http';
$lc_url   = getenv( 'LC_BOX_URL' ) ?: ( isset( $_SERVER['HTTP_HOST'] ) ? $lc_proto . '://' . $_SERVER['HTTP_HOST'] : '' );
if ( $lc_url ) {
	define( 'WP_HOME', rtrim( $lc_url, '/' ) );
	define( 'WP_SITEURL', rtrim( $lc_url, '/' ) );
}
if ( 'https' === $lc_proto || 0 === strpos( (string) $lc_url, 'https://' ) ) { $_SERVER['HTTPS'] = 'on'; } // behind the host's HTTPS edge
define( 'WP_ENVIRONMENT_TYPE', 'local' );
define( 'DISABLE_WP_CRON', true );
define( 'WP_AUTO_UPDATE_CORE', false );
define( 'FS_METHOD', 'direct' );
define( 'WP_MEMORY_LIMIT', '256M' );
