import type { Metadata } from "next";
import { PoliciesView } from "@/components/policies/PoliciesView";

export const metadata: Metadata = {
  title: "Risk Disclosure, Terms & Privacy Policy",
  description:
    "SEBI F&O risk disclosures, No Guaranteed Returns policy, Zerodha Kite Connect static IP terms, subscription billing, and API key security at Tradeio.site.",
  alternates: {
    canonical: "/policies",
  },
  openGraph: {
    title: "Risk Disclosure, Terms & Privacy Policy | Tradeio.site",
    description:
      "Mandatory compliance disclosures, static IP terms, subscription refund policy, and AES-256 broker privacy protections.",
    url: "https://tradeio.site/policies",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Tradeio.site Risk Disclosure & Terms",
      },
    ],
  },
};

export default function PoliciesPage() {
  return <PoliciesView />;
}
