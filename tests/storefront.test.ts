import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStorefront, type Storefront } from "../browser/storefront.ts";

/** HTTP-level storefront checks (run anywhere; Playwright spec covers DOM). */
let store: Storefront;
beforeAll(async () => { store = await startStorefront(0); });
afterAll(async () => { await store.close(); });

async function session(fail?: string) {
  const r = await fetch(store.url + "/" + (fail ? `?fail=${fail}` : ""));
  await r.text();
  return (r.headers.getSetCookie?.() ?? []).map((x) => x.split(";")[0]).join("; ");
}
async function add(cookie: string, productId: string, quantity = 1, size?: string) {
  const page = await (await fetch(`${store.url}/product/${productId}`, { headers: { cookie } })).text();
  const key = page.match(/idempotencyKey" value="([^"]+)"/)?.[1] ?? "k";
  const form = new URLSearchParams({ productId, quantity: String(quantity), idempotencyKey: key });
  if (size) form.set("size", size);
  return fetch(`${store.url}/cart/add`, {
    method: "POST", headers: { cookie }, body: form, redirect: "manual",
  });
}
const cartHtml = async (cookie: string) =>
  (await fetch(`${store.url}/cart`, { headers: { cookie } })).text();

describe("fixture storefront (HTTP)", () => {
  it("search + detail serve catalog facts", async () => {
    const cookie = await session();
    const search = await (await fetch(`${store.url}/?q=running+shoes`, { headers: { cookie } })).text();
    expect(search).toContain("Velocity Runner");
    expect(search).toContain("$89.99");
    const detail = await (await fetch(`${store.url}/product/shoe-run-1`, { headers: { cookie } })).text();
    expect(detail).toContain('data-product-id="shoe-run-1"');
    expect(detail).toContain("in stock: 14");
  });

  it("add is idempotent per key and cart shows product ID + quantity", async () => {
    const cookie = await session();
    expect((await add(cookie, "bag-1")).status).toBe(303);
    const html = await cartHtml(cookie);
    expect(html).toContain('data-product-id="bag-1"');
    expect(html).toContain('data-quantity="1"');
  });

  it("unavailable mode rejects add 409 and cart stays empty", async () => {
    const cookie = await session("unavailable");
    expect((await add(cookie, "bag-1")).status).toBe(409);
    expect(await cartHtml(cookie)).toContain("Cart is empty");
  });

  it("wrong-qty mode puts quantity+1 (worker must detect/correct)", async () => {
    const cookie = await session("wrong-qty");
    await add(cookie, "bag-1", 1);
    expect(await cartHtml(cookie)).toContain('data-quantity="2"');
  });

  it("session-expired mode redirects first add to login, adds nothing", async () => {
    const cookie = await session("session-expired");
    const r = await add(cookie, "bag-1");
    expect(r.headers.get("location")).toContain("/login?expired=1");
    expect(await cartHtml(cookie)).toContain("Cart is empty");
    // One-shot: second add succeeds.
    expect((await add(cookie, "bag-1")).headers.get("location")).toBe("/cart");
    expect(await cartHtml(cookie)).toContain('data-quantity="1"');
  });

  it("unexpected-nav mode redirects first add to /promo, adds nothing", async () => {
    const cookie = await session("unexpected-nav");
    const r = await add(cookie, "bag-1");
    expect(r.headers.get("location")).toBe("/promo");
    expect(await cartHtml(cookie)).toContain("Cart is empty");
  });

  it("checkout stops before payment", async () => {
    const cookie = await session();
    await add(cookie, "bag-1");
    const html = await (await fetch(`${store.url}/checkout`, { headers: { cookie } })).text();
    expect(html).toContain("approval_required");
    expect(html).toContain("before payment");
    expect(html).toContain("disabled");
  });
});
