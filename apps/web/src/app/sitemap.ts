import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-12-30T00:00:00.000Z");

  return [
    {
      url: "https://tradeio.site/",
      lastModified,
      changeFrequency: "weekly",
      priority: 1.0,
    },
    {
      url: "https://tradeio.site/login",
      lastModified,
      changeFrequency: "monthly",
      priority: 0.9,
    },
    {
      url: "https://tradeio.site/policies",
      lastModified,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: "https://tradeio.site/register",
      lastModified,
      changeFrequency: "monthly",
      priority: 0.4,
    },
    {
      url: "https://tradeio.site/forgot-password",
      lastModified,
      changeFrequency: "yearly",
      priority: 0.2,
    },
  ];
}
