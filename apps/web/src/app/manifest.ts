import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tradeio.site — Algorithmic Trading Terminal",
    short_name: "Tradeio",
    description:
      "Systematic algorithmic trading platform for NSE/BSE equities and F&O via Zerodha Kite Connect.",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0e14",
    theme_color: "#2563eb",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
