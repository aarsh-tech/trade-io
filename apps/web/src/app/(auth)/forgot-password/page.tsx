"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowLeft, Mail } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { AuthLayout } from "@/components/auth/AuthLayout";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { forgotPassword } = useAuth();
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      await forgotPassword(email);
      setSent(true);
    } catch {
      // toast handled in hook
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout
      title={!sent ? "Reset your password" : undefined}
      subtitle={
        !sent
          ? "Enter your registered email address to receive password reset instructions."
          : undefined
      }
      footerLink={{
        text: "Remember your password?",
        actionText: "Login to Tradeio.site",
        href: "/login",
      }}
    >
      {!sent ? (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="email" className="block text-sm font-medium">
              Email address
            </label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              autoComplete="email"
              name="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="h-12 bg-background md:h-12 md:text-sm"
            />
          </div>

          <Button
            type="submit"
            className="h-12 w-full rounded-lg text-sm md:h-12"
            loading={loading}
          >
            {loading ? "Sending..." : "Send reset link"}
          </Button>

          <div className="text-center pt-2">
            <Link
              href="/login"
              className="text-sm text-muted-foreground hover:text-accent-foreground transition-colors"
            >
              Back to login
            </Link>
          </div>
        </form>
      ) : (
        <div className="text-center py-2 space-y-4">
          <div className="h-12 w-12 bg-brand-subtle text-accent-foreground rounded-full flex items-center justify-center mx-auto">
            <Mail className="h-6 w-6" />
          </div>

          <div>
            <h2 className="text-base font-medium text-foreground">
              Check your email
            </h2>
            <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
              We&apos;ve sent password reset instructions to{" "}
              <span className="font-medium text-foreground">{email}</span>.
            </p>
          </div>

          <div className="pt-2 space-y-3">
            <Button
              variant="outline"
              className="w-full h-12 md:h-12 border-input text-foreground/80 font-medium rounded-lg text-xs hover:bg-muted cursor-pointer"
              onClick={() => setSent(false)}
            >
              Resend email
            </Button>

            <Link
              href="/login"
              className="flex items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-accent-foreground transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to login
            </Link>
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
