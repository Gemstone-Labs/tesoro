import type { NextConfig } from "next";

// Extra hosts allowed to load dev-only resources, e.g. a phone preview over Tailscale (comma-separated).
const nextConfig: NextConfig = {
  allowedDevOrigins: ["omarchy.tailde1773.ts.net", "100.91.135.33", ...(process.env.NEXT_DEV_ORIGINS?.split(",").filter(Boolean) ?? [])],
  // The Wallet replaced the Vault. Next passes the query string through (`/vault?deposit=1` keeps `deposit=1`).
  redirects: async () => [
    { source: "/vault", destination: "/wallet", permanent: false },
    // Play is home: the Lobby is gone. Old links, invites and emails keep their query string.
    { source: "/lobby", destination: "/play", permanent: false },
    // The Game id stays `block-puzzle`; people type the display name.
    { source: "/play/block-burst", destination: "/play/block-puzzle", permanent: false },
  ],
  // Another site cannot show Tesoro inside its page. Wallet browsers and shared links open it as the top page, which this allows.
  headers: async () => [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'self'" }] }],
};

export default nextConfig;
