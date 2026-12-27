import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "ShopperOS — verified shopping agent",
  description: "AI shopping agent with verified cart state, MCP tools, Playwright recovery, AgentBench evaluation.",
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">{children}</body>
    </html>
  );
}
