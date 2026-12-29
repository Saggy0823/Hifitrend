# HiFi Trend 17 storefront demo

A responsive storefront prototype based on the public-facing HiFi Trend 17 catalog. It includes the unchanged scroll-controlled sneaker hero sequence, one active Nike x Travis Scott — Tropical Ink demo product, category and price filters, sorting, product details, wishlist, bag, Hindi/English toggle, mobile navigation, customer accounts, orders, and an admin panel with multi-photo uploads. The home page limits its product preview to eight items; the standalone shop page shows all active products. The product illustration and details remain demo content and should be verified with the store owner.

## Run locally

Requires Node.js 24 or newer for built-in SQLite. From this folder run:

```powershell
node server.mjs
```

Open http://localhost:4173/storefront/ . Data is stored in `store.db`.

## Separate pages

- Home: `/storefront/`
- Shop: `/storefront/shop/`
- Product detail: `/storefront/product/PRODUCT_ID/`
- Account and profile: `/storefront/profile/`
- Shopping bag: `/storefront/cart/`
- Checkout: `/storefront/checkout/`
- Orders: `/storefront/orders/`
- Saved items: `/storefront/wishlist/`
- Admin: `/storefront/admin/`
- Admin login: `/storefront/admin/login/`

The page URLs can be opened directly; cart and saved items persist in the same browser, and account data uses the signed-in session.

## Product photos

In admin, open **Products**, add or edit a product, then choose up to five JPG, PNG, or WebP photos, each up to 4 MB. The storefront, product detail view, bag, and admin product list show the saved photo. Files are stored in `uploads/` inside this folder.

## Demo admin

- Email: `admin@hifitrend17.demo`
- Password: `HiFiDemo!2026`

The demo supports email/password, demo Google sign-in, and a demo phone OTP. Real Google OAuth, SMS delivery, and Stripe checkout require credentials in `.env`. The demo payment option records an order only; it does not charge a card.

## Passwords

**Customers:** Sign in, **Forgot password?**, enter the 6-digit code sent by email, then choose a new password. Set `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` in `.env` (port 465; for Gmail use an App Password) and restart. Without them, demo mode prints the code in the server terminal and production mode disables the reset.

**Admin:** Sign in only at `/storefront/admin/login/`. **Forgot password?** there asks for the 24-character recovery key, then lets you set a new password. Create the key with `node set-recovery-key.mjs`. Keep it outside the project folder.

## Owner guide

Open `/storefront/admin/login/`. Under Products, edit a demo row or add an owner-verified item, add up to five photos, select a category, and set price, comparison price, size options, stock, and visibility. In Store settings, update the public phone, support email, hours, address, Instagram URL, and shipping charges. The sample shipping default is free. Orders can be reviewed and their status updated in the Orders tab.

The demo records COD and ₹150 advance plus COD orders without taking payment. Stripe is the existing full-prepaid demo integration; the V2 Razorpay advance flow still needs Razorpay test keys and server-side signature/webhook wiring. Live Google sign-in and real SMS also need provider credentials. Reviews, shipment tracking, invoices, customer email alerts, and Hindi translations beyond the primary navigation/filter controls are not implemented yet.

## Before production

Set a strong `DEMO_ADMIN_PASSWORD`, `SESSION_SECRET`, and any desired provider credentials. Confirm product names, authenticity, stock, pricing, shipping, returns, taxes, legal pages, and payment configuration with HiFi Trend before publishing.
