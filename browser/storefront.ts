/**
 * Local storefront fixture for ShopperOS browser automation.
 *
 * A real little HTTP store (server-rendered pages, cookie session,
 * server-side cart) seeded from the same fixture catalog the agent and
 * MCP tools use. It is NOT a real store and proves nothing about live
 * ecommerce sites; it exists so browser state verification and failure
 * recovery can be tested deterministically.
 *
 * Failure modes via ?fail=<mode> (stored in a cookie):
 *   popup            newsletter dialog blocks the page until dismissed
 *   unavailable      product page shows out of stock, add rejected 409
 *   cart-timeout     first add response delayed 3s (one-shot)
 *   delayed          add response delayed 1.2s, then succeeds
 *   wrong-qty        add puts quantity+1 in the cart
 *   session-expired  first add clears the auth session -> login (one-shot)
 *   unexpected-nav   first add redirects to /promo, nothing added (one-shot)
 * Checkout always stops before payment. No order is ever submitted.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { Catalog } from "../src/shopper/catalog.ts";
import type { Product } from "../src/shopper/schemas.ts";

export type FailMode =
  | "popup" | "unavailable" | "cart-timeout" | "delayed"
  | "wrong-qty" | "session-expired" | "unexpected-nav";

interface CartLine { productId: string; quantity: number; size?: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(v.join("="));
  }
  return out;
}

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return new URLSearchParams(Buffer.concat(chunks).toString());
}

export interface Storefront { url: string; close: () => Promise<void> }

export async function startStorefront(port = 0): Promise<Storefront> {
  const catalog = new Catalog();
  const carts = new Map<string, CartLine[]>();       // anonId -> lines
  const seenIdempotency = new Map<string, Set<string>>();
  const consumedOneShot = new Map<string, Set<string>>();

  const cartOf = (anon: string) => carts.get(anon) ?? [];
  const once = (anon: string, mode: string) => {
    const set = consumedOneShot.get(anon) ?? new Set<string>();
    if (set.has(mode)) return false;
    set.add(mode); consumedOneShot.set(anon, set);
    return true;
  };

  function page(req: IncomingMessage, title: string, inner: string): string {
    const c = cookies(req);
    const popup = c.fail_mode === "popup" && c.popup_dismissed !== "1"
      ? `<div id="popup" role="dialog" aria-label="Newsletter" style="position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;z-index:10">
           <div style="background:#fff;padding:24px"><p>Join our newsletter?</p>
           <button id="popup-close">No thanks</button></div></div>
         <script>document.getElementById('popup-close').onclick=()=>{
           document.cookie='popup_dismissed=1;path=/';
           document.getElementById('popup').remove();}</script>`
      : "";
    const session = c.session
      ? `<p id="session">signed in as ${esc(c.session)}</p>`
      : `<p id="session">signed out</p><a href="/login">Sign in</a>`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
      <title>${esc(title)} — Fixture Storefront</title></head><body>
      <header><a href="/">Fixture Storefront</a> ${session}
      <a href="/cart">Cart</a></header>${inner}${popup}</body></html>`;
  }

  function send(res: ServerResponse, status: number, html: string, headers: Record<string, string | string[]> = {}) {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
    res.end(html);
  }
  const redirect = (res: ServerResponse, to: string, headers: Record<string, string | string[]> = {}) => {
    res.writeHead(303, { location: to, ...headers }); res.end();
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const c = cookies(req);
      const setCookies: string[] = [];
      let anon = c.anon_id;
      if (!anon) { anon = randomUUID(); setCookies.push(`anon_id=${anon};path=/;max-age=86400`); }
      const failParam = url.searchParams.get("fail");
      if (failParam) setCookies.push(`fail_mode=${encodeURIComponent(failParam)};path=/;max-age=3600`);
      const fail = failParam ?? c.fail_mode;
      const hdr: Record<string, string | string[]> = setCookies.length ? { "set-cookie": setCookies } : {};
      const productCard = (p: Product) =>
        `<li data-testid="product" data-product-id="${p.id}" data-name="${esc(p.name)}"
           data-category="${esc(p.category)}" data-price="${p.priceUsd}" data-rating="${p.rating}"
           data-stock="${p.stock}" data-sizes="${esc(p.sizes.join(","))}" data-colors="${esc(p.colors.join(","))}">
           <a href="/product/${p.id}">${esc(p.name)}</a>
           <span data-testid="price">$${p.priceUsd.toFixed(2)}</span>
           <span>rating ${p.rating}</span><span>stock ${p.stock}</span></li>`;

      if (req.method === "GET" && url.pathname === "/") {
        const q = url.searchParams.get("q") ?? "";
        const products = q
          ? catalog.search({ query: q, inStockOnly: false, limit: 20 })
          : catalog.all().slice(0, 20);
        return send(res, 200, page(req, "Home", `
          <h1>Fixture Storefront</h1>
          <form action="/" method="get"><label>Search
            <input name="q" value="${esc(q)}"></label>
            <button type="submit">Search</button></form>
          <ul>${products.map(productCard).join("")}</ul>`), hdr);
      }

      const detail = url.pathname.match(/^\/product\/([\w-]+)$/);
      if (req.method === "GET" && detail) {
        const p = catalog.get(detail[1]!);
        if (!p) return send(res, 404, page(req, "Not found", "<h1>Product not found</h1>"), hdr);
        const unavailable = fail === "unavailable" || p.stock <= 0;
        const sizes = p.sizes.length
          ? `<label>Size <select name="size">${p.sizes.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>`
          : "";
        return send(res, 200, page(req, p.name, `
          <h1 data-testid="product-name" data-product-id="${p.id}" data-name="${esc(p.name)}"
            data-category="${esc(p.category)}" data-price="${p.priceUsd}" data-rating="${p.rating}"
            data-stock="${unavailable ? 0 : p.stock}" data-sizes="${esc(p.sizes.join(","))}"
            data-colors="${esc(p.colors.join(","))}">${esc(p.name)}</h1>
          <p data-testid="price">$${p.priceUsd.toFixed(2)}</p>
          <p>rating ${p.rating}</p>
          <p data-testid="stock">${unavailable ? "out of stock" : `in stock: ${p.stock}`}</p>
          <form action="/cart/add" method="post">
            <input type="hidden" name="productId" value="${p.id}">
            <input type="hidden" name="idempotencyKey" value="${randomUUID()}">
            ${sizes}
            <label>Quantity <input name="quantity" type="number" value="1" min="1" max="10"></label>
            <button type="submit" ${unavailable ? "disabled" : ""}>Add to cart</button>
          </form>
          ${unavailable ? '<p data-testid="unavailable">This product is unavailable.</p>' : ""}`), hdr);
      }

      if (req.method === "POST" && url.pathname === "/cart/add") {
        const form = await body(req);
        const productId = form.get("productId") ?? "";
        const quantity = Math.max(1, Math.min(10, Number(form.get("quantity") ?? 1) || 1));
        const size = form.get("size") ?? undefined;
        const key = form.get("idempotencyKey") ?? "";
        const p = catalog.get(productId);
        if (!p) return send(res, 404, page(req, "Not found", "<h1>Product not found</h1>"), hdr);
        if (fail === "unavailable" || p.stock <= 0)
          return send(res, 409, page(req, "Unavailable",
            `<h1>Unavailable</h1><p data-testid="unavailable">${esc(p.name)} is unavailable.</p>`), hdr);
        if (fail === "session-expired" && once(anon, "session-expired"))
          return redirect(res, "/login?expired=1",
            { "set-cookie": [...setCookies, "session=;path=/;max-age=0"] });
        if (fail === "unexpected-nav" && once(anon, "unexpected-nav"))
          return redirect(res, "/promo", hdr);
        if (fail === "cart-timeout" && once(anon, "cart-timeout")) await sleep(3000);
        if (fail === "delayed") await sleep(1200);

        const seen = seenIdempotency.get(anon) ?? new Set<string>();
        if (!seen.has(key)) {
          seen.add(key); seenIdempotency.set(anon, seen);
          const lines = cartOf(anon).map((l) => ({ ...l }));
          const addQty = fail === "wrong-qty" ? quantity + 1 : quantity;
          const existing = lines.find((l) => l.productId === productId && l.size === size);
          if (existing) existing.quantity += addQty;
          else lines.push({ productId, quantity: addQty, ...(size ? { size } : {}) });
          carts.set(anon, lines);
        }
        return redirect(res, "/cart", hdr);
      }

      if (req.method === "GET" && url.pathname === "/cart") {
        const lines = cartOf(anon);
        const rows = lines.map((l) => {
          const p = catalog.get(l.productId)!;
          return `<li data-testid="cart-item" data-product-id="${l.productId}" data-quantity="${l.quantity}"
            data-name="${esc(p.name)}" data-unit-price="${p.priceUsd}" data-size="${esc(l.size ?? "")}">
            ${esc(p.name)}${l.size ? ` size ${esc(l.size)}` : ""} x ${l.quantity}
            $${(p.priceUsd * l.quantity).toFixed(2)}
            <form action="/cart/set" method="post">
              <input type="hidden" name="productId" value="${l.productId}">
              ${l.size ? `<input type="hidden" name="size" value="${esc(l.size)}">` : ""}
              <label>Quantity <input name="quantity" type="number" value="${l.quantity}" min="0" max="10"></label>
              <button type="submit">Update quantity</button></form>
            <form action="/cart/remove" method="post">
              <input type="hidden" name="productId" value="${l.productId}">
              <button type="submit">Remove</button></form></li>`;
        }).join("");
        return send(res, 200, page(req, "Cart", `
          <h1>Cart</h1>
          ${lines.length ? `<ul>${rows}</ul><a href="/checkout">Prepare checkout</a>`
            : '<p data-testid="cart-empty">Cart is empty</p>'}`), hdr);
      }

      if (req.method === "POST" && url.pathname === "/cart/set") {
        const form = await body(req);
        const productId = form.get("productId") ?? "";
        const size = form.get("size") ?? undefined;
        const quantity = Math.max(0, Math.min(10, Number(form.get("quantity") ?? 0) || 0));
        let lines = cartOf(anon).map((l) => ({ ...l }));
        if (quantity === 0) lines = lines.filter((l) => !(l.productId === productId && l.size === size));
        else for (const l of lines)
          if (l.productId === productId && l.size === size) l.quantity = quantity;
        carts.set(anon, lines);
        return redirect(res, "/cart", hdr);
      }

      if (req.method === "POST" && url.pathname === "/cart/remove") {
        const form = await body(req);
        const productId = form.get("productId") ?? "";
        carts.set(anon, cartOf(anon).filter((l) => l.productId !== productId));
        return redirect(res, "/cart", hdr);
      }

      if (req.method === "GET" && url.pathname === "/checkout") {
        const lines = cartOf(anon);
        const total = lines.reduce((s, l) => s + catalog.get(l.productId)!.priceUsd * l.quantity, 0);
        return send(res, 200, page(req, "Checkout", `
          <h1>Checkout</h1>
          <p data-testid="checkout-status">approval_required: stopping before payment.
          Human approval required. No order submitted.</p>
          <p>Total $${total.toFixed(2)} for ${lines.reduce((s, l) => s + l.quantity, 0)} item(s)</p>
          <button disabled>Pay now</button>`), hdr);
      }

      if (req.method === "GET" && url.pathname === "/login") {
        return send(res, 200, page(req, "Sign in", `
          <h1>Sign in</h1>
          ${url.searchParams.get("expired") ? '<p data-testid="session-expired">Session expired. Sign in again.</p>' : ""}
          <form action="/login" method="post">
            <label>Username <input name="username" value="user-1"></label>
            <button type="submit">Sign in</button></form>`), hdr);
      }
      if (req.method === "POST" && url.pathname === "/login") {
        const form = await body(req);
        const user = (form.get("username") || "user-1").slice(0, 40);
        return redirect(res, "/", { "set-cookie": [...setCookies, `session=${encodeURIComponent(user)};path=/;max-age=86400`] });
      }

      if (req.method === "GET" && url.pathname === "/promo")
        return send(res, 200, page(req, "Promo", "<h1>Promo</h1><p>Unexpected detour.</p>"), hdr);

      return send(res, 404, page(req, "Not found", "<h1>Not found</h1>"), hdr);
    } catch (e) {
      send(res, 500, `<h1>Storefront error</h1><p>${esc(e instanceof Error ? e.message : String(e))}</p>`);
    }
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// Standalone: npm run storefront (PORT env, default 4173)
if (process.argv[1]?.endsWith("storefront.ts")) {
  const { url } = await startStorefront(Number(process.env.PORT ?? 4173));
  console.log(`fixture storefront at ${url} (local only, checkout stops before payment)`);
}
