"use client";
import { useEffect, useRef, useState } from "react";

type Product = { id: string; name: string; category: string; priceUsd: number; rating: number; stock: number; sizes: string[]; colors: string[]; attributes: Record<string, string> };
type Cart = { items: { productId: string; name: string; quantity: number; unitPriceUsd: number; size?: string }[]; subtotalUsd: number; itemCount: number };
type Trace = { task_id: string; model_provider: string; model: string; status: string; latency_ms: number; actual_outcome: string; steps: { tool: string; ok?: boolean; verification?: string; failureCategory?: string; retries: number; durationMs: number }[] };
type ChatResult = {
  mode: string; modelLabel: string; text: string; products: Product[];
  comparison: { products: Product[]; cheapestId: string; highestRatedId: string } | null;
  cart: Cart; verifiedAdd: boolean;
  failure: { category: string; message: string; recovered: boolean } | null;
  trace: Trace;
};
type EvalData = { source: string; latest: { model: string; agentVersion: string; executedAt: string; metrics: Record<string, unknown> & { failureBreakdown: Record<string, number> }; comparison: { successRateDelta: number; note: string } }; baseline: Record<string, unknown> };

const pct = (v: unknown) => typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "—";

export default function Page() {
  const [sessionId] = useState(() => `web-${Math.random().toString(36).slice(2, 10)}`);
  const [input, setInput] = useState("running shoes size 10 under $100, compare them and add the best one");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ChatResult | null>(null);
  const [history, setHistory] = useState<{ role: string; text: string }[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [evalData, setEvalData] = useState<EvalData | null>(null);
  const [checkoutMsg, setCheckoutMsg] = useState("");
  const lastIds = useRef<string[]>([]);

  useEffect(() => { fetch("/api/eval").then((r) => r.json()).then((d) => setEvalData(d as EvalData)).catch(() => {}); }, []);

  async function post(url: string, body: unknown) {
    setBusy(true);
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return await r.json() as any;
    } finally { setBusy(false); }
  }
  async function send(message: string) {
    if (!message.trim()) return;
    setHistory((h) => [...h, { role: "you", text: message }]);
    const data = await post("/api/chat", {
      message, lastProductIds: lastIds.current,
      history: history.slice(-12).map((h) => ({
        role: h.role === "you" ? "user" : "assistant", content: h.text,
      })),
    });
    if (data.products?.length) lastIds.current = data.products.map((p: Product) => p.id);
    setResult(data);
    setHistory((h) => [...h, { role: "agent", text: data.text ?? data.message ?? "No response" }]);
  }
  async function add(p: Product) {
    const size = p.sizes.includes("10") ? "10" : p.sizes[0];
    const data = await post("/api/cart", { action: "add", sessionId, productId: p.id, size, quantity: 1 });
    setResult((prev) => prev ? { ...prev, cart: data.cart, verifiedAdd: Boolean(data.result?.data?.verified), trace: data.trace,
      failure: data.result?.ok ? null : { ...data.result.error, recovered: false },
      text: data.result?.ok ? `Added ${p.name}${size ? ` size ${size}` : ""}. ${data.result.data.verification}.` : `Add failed: ${data.result.error.message}` } : prev);
  }
  async function cartOp(action: string, productId?: string) {
    const data = await post("/api/cart", { action, sessionId, productId });
    if (action === "checkout") setCheckoutMsg(data.result?.ok ? data.result.data.message : data.result?.error?.message ?? "");
    setResult((prev) => prev ? { ...prev, cart: data.cart, trace: data.trace } : prev);
  }
  async function failureDemo() {
    const data = await post("/api/demo", { sessionId });
    if (data.products?.length) lastIds.current = data.products.map((p: Product) => p.id);
    setResult(data);
    setHistory((h) => [...h, { role: "agent", text: data.text }]);
  }
  const m = evalData?.latest.metrics;

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-3xl font-bold">ShopperOS</h1>
        <p className="mt-1 text-zinc-400">Shopping agent that never trusts its own claim. Cart success only after verified state is re-read.</p>
        <p className="mt-2 text-sm text-amber-300">
          Fixture catalog (36 products) and local storefront, not a live store.{" "}
          {result ? `Mode: ${result.modelLabel}.` : "No API key: scripted-mock planner (not an LLM). Set ANTHROPIC_API_KEY or OPENAI_API_KEY server-side for the real Vercel AI SDK agent."}
        </p>
      </header>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send(input)}
            className="flex-1 rounded-lg bg-zinc-950 px-3 py-2 outline-none ring-zinc-700 focus:ring-2"
            placeholder="Ask for products, compare, add to cart…" aria-label="Shopping request" />
          <button disabled={busy} onClick={() => send(input)} className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold disabled:opacity-50">
            {busy ? "Working…" : "Ask agent"}
          </button>
          <button disabled={busy} onClick={failureDemo} className="rounded-lg bg-zinc-800 px-4 py-2 disabled:opacity-50">
            Run failure + recovery demo
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          {["headphones under $100", "compare them", "add the second one", "cheaper one", "backpack under $60 add the best one"].map((q) => (
            <button key={q} onClick={() => { setInput(q); send(q); }} className="rounded-full border border-zinc-700 px-3 py-1 text-zinc-300">{q}</button>
          ))}
        </div>
        {history.length > 0 && (
          <div className="mt-4 space-y-2">
            {history.map((h, i) => (
              <p key={i} className={h.role === "you" ? "text-zinc-300" : "text-emerald-200"}>
                <span className="font-semibold">{h.role === "you" ? "You: " : "Agent: "}</span>{h.text}
              </p>
            ))}
          </div>
        )}
        {result?.failure && (
          <p className={`mt-3 rounded-lg p-3 text-sm ${result.failure.recovered ? "bg-emerald-950 text-emerald-200" : "bg-red-950 text-red-200"}`}>
            Failure: {result.failure.category} — {result.failure.message}
            {result.failure.recovered ? " Recovered with verified state." : " Not recovered; cart not claimed changed."}
          </p>
        )}
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2">
          <h2 className="mb-3 text-xl font-semibold">Products from tool results</h2>
          {!result?.products.length && <p className="text-zinc-500">Ask the agent. Products appear only from real catalog tool results.</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {result?.products.map((p) => (
              <article key={p.id} className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
                <h3 className="font-semibold">{p.name}</h3>
                <p className="text-sm text-zinc-400">{p.id} · {p.category}</p>
                <p className="mt-2">${p.priceUsd.toFixed(2)} · rating {p.rating} · stock {p.stock}</p>
                <p className="text-sm text-zinc-400">{Object.entries(p.attributes).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>
                {p.sizes.length > 0 && <p className="text-sm text-zinc-400">Sizes: {p.sizes.join(", ")}</p>}
                <div className="mt-3 flex gap-2">
                  <button onClick={() => add(p)} disabled={busy || p.stock <= 0} className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold disabled:opacity-40">Add verified</button>
                  <label className="flex items-center gap-1 text-sm text-zinc-300">
                    <input type="checkbox" checked={compareIds.includes(p.id)}
                      onChange={(e) => setCompareIds((ids) => e.target.checked ? [...ids, p.id].slice(-5) : ids.filter((x) => x !== p.id))} />
                    compare
                  </label>
                </div>
              </article>
            ))}
          </div>
          {compareIds.length >= 2 && (
            <button className="mt-3 rounded-lg bg-zinc-800 px-4 py-2" onClick={() => { lastIds.current = compareIds; send("compare them"); }}>
              Compare selected ({compareIds.length})
            </button>
          )}
          {result?.comparison && (
            <div className="mt-4 overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900 p-4">
              <h3 className="mb-2 font-semibold">Comparison (catalog evidence)</h3>
              <table className="w-full text-left text-sm">
                <thead><tr className="text-zinc-400"><th className="py-1">Product</th><th>Price</th><th>Rating</th><th>Stock</th><th /></tr></thead>
                <tbody>
                  {result.comparison.products.map((p) => (
                    <tr key={p.id} className="border-t border-zinc-800">
                      <td className="py-1">{p.name}</td><td>${p.priceUsd.toFixed(2)}</td><td>{p.rating}</td><td>{p.stock}</td>
                      <td>{p.id === result.comparison!.cheapestId ? "cheapest " : ""}{p.id === result.comparison!.highestRatedId ? "highest rated" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="space-y-6">
          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <h2 className="text-xl font-semibold">Verified cart</h2>
            {!result?.cart.items.length && <p className="mt-2 text-zinc-500">Cart empty.</p>}
            {result?.cart.items.map((i) => (
              <div key={i.productId + (i.size ?? "")} className="mt-2 flex items-center justify-between gap-2">
                <span>{i.name}{i.size ? ` (${i.size})` : ""} × {i.quantity} — ${(i.unitPriceUsd * i.quantity).toFixed(2)}</span>
                <button onClick={() => cartOp("remove", i.productId)} className="rounded bg-zinc-800 px-2 py-1 text-sm">Remove</button>
              </div>
            ))}
            {result && <p className="mt-3 font-semibold">Subtotal ${result.cart.subtotalUsd.toFixed(2)} · {result.cart.itemCount} items</p>}
            {result?.verifiedAdd && <p className="mt-1 text-sm text-emerald-300">Last add verified by re-reading cart state.</p>}
            <button onClick={() => cartOp("checkout")} disabled={!result?.cart.items.length}
              className="mt-3 w-full rounded-lg bg-amber-600 px-4 py-2 font-semibold text-zinc-950 disabled:opacity-40">
              Prepare checkout (stop before payment)
            </button>
            {checkoutMsg && <p className="mt-2 text-sm text-amber-200">{checkoutMsg}</p>}
          </section>

          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <h2 className="text-xl font-semibold">Execution trace</h2>
            {!result && <p className="mt-2 text-zinc-500">Trace appears after a request.</p>}
            {result && (
              <div className="mt-2 text-sm">
                <p className="text-zinc-400">{result.trace.task_id} · {result.trace.model_provider}/{result.trace.model} · {result.trace.status} · {result.trace.latency_ms} ms</p>
                <ol className="mt-2 space-y-1">
                  {result.trace.steps.map((s, i) => (
                    <li key={i} className={s.ok ? "text-zinc-200" : "text-red-300"}>
                      {s.tool} {s.ok ? "ok" : `failed (${s.failureCategory})`} · {s.durationMs} ms
                      {s.retries ? ` · retries ${s.retries}` : ""}
                      {s.verification ? <span className="block text-emerald-300">{s.verification}</span> : null}
                    </li>
                  ))}
                </ol>
                <p className="mt-2 text-zinc-400">Outcome: {result.trace.actual_outcome}</p>
              </div>
            )}
          </section>
        </aside>
      </div>

      <section className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
        <h2 className="text-xl font-semibold">AgentBench evaluation</h2>
        {!m && <p className="mt-2 text-zinc-500">Loading benchmark file…</p>}
        {m && evalData && (
          <>
            <p className="mt-1 text-sm text-zinc-400">
              Source: {evalData.source}. Agent {evalData.latest.agentVersion}, model {evalData.latest.model},
              executed {evalData.latest.executedAt}. Fixture catalog, scripted-mock: cost $0 by construction, real-model cost not measured.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Task success", `${pct(m.successRate)} (${String(m.successes)}/${String(m.tasks)})`],
                ["Tool execution success", pct(m.toolExecutionSuccessRate)],
                ["Tool selection accuracy", pct(m.toolSelectionAccuracy)],
                ["Tool argument accuracy", pct(m.toolArgumentAccuracy)],
                ["Product selection", pct(m.productSelectionRate)],
                ["Cart verification", pct(m.cartVerificationAccuracy)],
                ["Recovery success", `${pct(m.recoverySuccessRate)} (n=${String(m.recoveryN)})`],
                ["p50 latency", `${String(m.p50LatencyMs)} ms`],
                ["p95 latency", `${String(m.p95LatencyMs)} ms`],
                ["Cost / success", `$${Number(m.costPerSuccessfulTaskUsd).toFixed(4)} (mock)`],
                ["Baseline delta", `${(evalData.latest.comparison.successRateDelta * 100).toFixed(1)} pp`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg bg-zinc-950 p-3">
                  <p className="text-sm text-zinc-400">{k}</p><p className="text-lg font-semibold">{v}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-sm text-zinc-400">
              Failure categories: {Object.entries(m.failureBreakdown).map(([k, v]) => `${k} ×${v}`).join(", ")}.
              {" "}{evalData.latest.comparison.note}
            </p>
          </>
        )}
      </section>
      <footer className="mt-6 text-sm text-zinc-500">
        Checkout preparation stops before payment. No real payment, no live store. MCP: <code>npm run mcp</code> · Storefront fixture: <code>npm run storefront</code> · Eval: <code>npm run eval</code>
      </footer>
    </main>
  );
}
