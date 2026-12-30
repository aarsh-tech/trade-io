import { ImageResponse } from "next/og";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#0b0e14",
          color: "#e6edf6",
          padding: "56px 64px",
          fontFamily: "system-ui, sans-serif",
          backgroundImage:
            "radial-gradient(circle at 82% 18%, rgba(37, 99, 235, 0.22), transparent 46%), radial-gradient(circle at 18% 85%, rgba(16, 185, 129, 0.14), transparent 42%)",
          border: "1px solid #1e293b",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            <div
              style={{
                width: "52px",
                height: "52px",
                borderRadius: "14px",
                background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#ffffff",
                fontSize: "28px",
                fontWeight: 700,
              }}
            >
              ⚡
            </div>
            <div style={{ display: "flex", fontSize: "30px", fontWeight: 700, letterSpacing: "-0.02em" }}>
              Tradeio<span style={{ color: "#94a3b8", fontWeight: 400 }}>.site</span>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "8px 16px",
              borderRadius: "999px",
              border: "1px solid rgba(59, 130, 246, 0.35)",
              backgroundColor: "rgba(37, 99, 235, 0.12)",
              color: "#93c5fd",
              fontSize: "18px",
              fontWeight: 600,
            }}
          >
            NSE · BSE · ZERODHA KITE CONNECT
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "920px" }}>
          <div
            style={{
              fontSize: "58px",
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
              color: "#f8fafc",
            }}
          >
            Systematic Execution. Exact Cost &amp; Risk Control.
          </div>
          <div style={{ fontSize: "24px", lineHeight: 1.4, color: "#94a3b8" }}>
            Automated intraday equity &amp; index strategies with server-side stop losses, RMS kill switches, live scanners, and FIFO net P&amp;L accounting.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid #1e293b",
            paddingTop: "24px",
            fontSize: "19px",
            color: "#94a3b8",
          }}
        >
          <div style={{ display: "flex", gap: "28px" }}>
            <span style={{ color: "#34d399", fontWeight: 600 }}>● Paper &amp; Live Engines</span>
            <span>● AES-256 Broker Vault</span>
            <span>● 15:05 IST Auto Square-Off</span>
          </div>
          <div style={{ color: "#60a5fa", fontWeight: 600 }}>tradeio.site</div>
        </div>
      </div>
    ),
    { ...size }
  );
}
