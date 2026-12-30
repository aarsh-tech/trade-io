import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/LoginForm";

export const metadata: Metadata = {
  title: "Sign In — Algorithmic Trading Terminal",
  description:
    "Sign in to Tradeio.site to deploy automated NSE/BSE equity and F&O strategies on Zerodha Kite Connect with live RMS guardrails and FIFO P&L reporting.",
  alternates: {
    canonical: "/login",
  },
  openGraph: {
    title: "Sign In | Tradeio.site Algorithmic Trading Terminal",
    description:
      "Access your automated Zerodha Kite Connect strategies, real-time scanners, RMS kill switch, and net P&L ledger.",
    url: "https://tradeio.site/login",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Tradeio.site Terminal Sign In",
      },
    ],
  },
};

export default function LoginPage() {
  return <LoginForm />;
}
