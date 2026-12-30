import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Providers } from "@/components/providers";
import { ThemedToaster } from "@/components/themed-toaster";

// Self-hosted (latin subset from Google Fonts): next/font/google fetches at build
// time and intermittently fails the Cloudflare Pages build under Turbopack.
const plexSans = localFont({
  src: [{ path: "./fonts/ibm-plex-sans-latin-var.woff2", weight: "400 600", style: "normal" }],
  variable: "--font-plex-sans",
  display: "swap",
});

const plexMono = localFont({
  src: [
    { path: "./fonts/ibm-plex-mono-latin-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-mono-latin-500.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://tradeio.site"),
  title: {
    default: "Tradeio.site — Algorithmic Trading Platform for NSE & Zerodha",
    template: "%s | Tradeio.site",
  },
  description:
    "Systematic algorithmic trading terminal for Indian equities, NIFTY & SENSEX F&O, Zerodha Kite Connect execution, real-time scanners, RMS kill switches, and FIFO net P&L accounting.",
  keywords: [
    "Tradeio",
    "tradeio.site",
    "algorithmic trading India",
    "Zerodha Kite Connect algo",
    "NSE BSE intraday algo",
    "NIFTY SENSEX option buying",
    "in-play fade strategy",
    "EMA VWAP crossover",
    "FIFO P&L ledger",
    "automated risk management",
  ],
  authors: [{ name: "Tradeio", url: "https://tradeio.site" }],
  creator: "Tradeio",
  publisher: "Tradeio",
  category: "finance",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "en_IN",
    url: "https://tradeio.site",
    siteName: "Tradeio.site",
    title: "Tradeio.site — Algorithmic Trading Platform for NSE & Zerodha",
    description:
      "Execute backtested intraday equity and F&O strategies on Zerodha Kite Connect with automated stop-loss orders, RMS kill switches, and exact FIFO net P&L accounting.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Tradeio.site — Systematic Execution & Algorithmic Trading Platform",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Tradeio.site — Algorithmic Trading Platform for NSE & Zerodha",
    description:
      "Systematic intraday equity & F&O execution on Zerodha Kite Connect with built-in risk guardrails and exact brokerage/STT ledger.",
    images: ["/og-image.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    shortcut: "/icon.svg",
    apple: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${plexSans.variable} ${plexMono.variable} font-sans antialiased bg-background text-foreground min-h-screen`}>
        <Providers>
          {children}
          <ThemedToaster />
        </Providers>
      </body>
    </html>
  );
}

