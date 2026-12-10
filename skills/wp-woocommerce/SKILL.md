---
name: wp-woocommerce
description: "Use for WooCommerce stores: products, variations, categories, attributes, checkout/cart pages, shipping, taxes, coupons, WC REST API (/wc/v3), WP-CLI `wp wc`, and WooCommerce hooks/templates."
---

# WooCommerce Operations & Storefront Guide

## 1. Fast Discovery
- Check active WooCommerce plugins via `list_plugins` and endpoints via `wp_rest_read` (`/wc/v3/products`, `/wc/v3/orders`, `/wc/v3/settings/general`).
- Storefront pages (`shop`, `cart`, `checkout`, `my-account`) use either WooCommerce blocks (`woocommerce/cart`, `woocommerce/checkout`) or classic shortcodes (`[woocommerce_cart]`, `[woocommerce_checkout]`, `[woocommerce_my_account]`).

## 2. Products & Categories
- Read/create/update products via `wp_rest_read` / `wp_rest_write` on `wc/v3/products` and `wc/v3/products/categories`.
- For variable products, create the parent product (`type: "variable"`, `attributes`) first, then POST variations to `wc/v3/products/<id>/variations`.
- Always verify product archive and single-product templates on desktop and mobile (`screenshot_page`).

## 3. Checkout, Cart & Payments Safety
- Never delete or break `[woocommerce_checkout]` / `woocommerce/checkout` blocks on the checkout page.
- Test cart -> checkout flow visually in `browser_open` / `browser_click` when modifying checkout fields or payment gateways.
- For custom hooks (e.g. `woocommerce_before_add_to_cart_button`, `woocommerce_checkout_fields`), prefer a child theme or custom mu-plugin/snippet rather than editing core plugin files.
