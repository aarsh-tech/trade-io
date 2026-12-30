import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/login", "/policies", "/register", "/forgot-password"],
        disallow: [
          "/dashboard",
          "/strategies",
          "/orders",
          "/positions",
          "/ledger",
          "/portfolio",
          "/brokers",
          "/settings",
          "/subscription",
          "/admin",
          "/in-play-radar",
          "/intraday-picks",
          "/live-screener",
          "/oi-buildup",
          "/order-blocks",
          "/swing-scanner",
          "/chart",
          "/reset-password",
          "/api/",
        ],
      },
    ],
    sitemap: "https://tradeio.site/sitemap.xml",
    host: "https://tradeio.site",
  };
}
