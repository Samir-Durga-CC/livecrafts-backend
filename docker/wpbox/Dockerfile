# Livecrafts WordPress box: WordPress + SQLite + the Livecrafts plugin, already installed. Starts in about a second.
# Build context is assembled by src/wpbox/index.ts: this folder + ./plugin (the plugin) + wp-cli.phar + sqlite.zip
# + extra-plugins/<slug>.zip for each plugin in plugins.txt (ACF, Elementor: installed and active in every box).
FROM wordpress:php8.3-apache

# wp-cli.phar and sqlite.zip are downloaded on the host by src/wpbox/index.ts (the build network cannot always do TLS).
COPY wp-cli.phar /usr/local/bin/wp
COPY sqlite.zip /tmp/sqlite.zip
COPY extra-plugins/ /tmp/extra-plugins/
RUN chmod 755 /usr/local/bin/wp

COPY plugin/ /tmp/livecrafts/
COPY lc-sandbox.php wp-config-extra.php router.php bake.sh plugins.txt /opt/lc/
COPY lc-wp /usr/local/bin/lc-wp
COPY lc-elementor-mcp /usr/local/bin/lc-elementor-mcp
RUN chmod 755 /usr/local/bin/lc-wp /usr/local/bin/lc-elementor-mcp /opt/lc/bake.sh && bash /opt/lc/bake.sh && rm -rf /tmp/sqlite.zip /tmp/livecrafts /tmp/extra-plugins

EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/lc-wp"]
CMD ["up"]
