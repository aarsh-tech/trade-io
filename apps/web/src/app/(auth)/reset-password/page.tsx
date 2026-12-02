"use client";

import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Eye, EyeOff, ArrowLeft } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { AuthLayout } from "@/components/auth/AuthLayout";

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const { resetPassword } = useAuth();

  const [form, setForm] = useState({ password: "", confirm: "" });
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (form.password !== form.confirm) {
      return;
    }
    if (!token) return;

    setLoading(true);
    try {
      await resetPassword({ token, newPassword: form.password });
    } catch {
      // handled in hook
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <div className="text-center py-4 space-y-4">
        <h2 className="text-base font-medium text-foreground">Invalid link</h2>
        <p className="text-sm text-muted-foreground">
          This password reset link is invalid or has expired.
        </p>
        <Button asChild className="h-12 w-full rounded-lg md:h-12">
          <Link href="/forgot-password">Request new link</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <label htmlFor="password" className="block text-sm font-medium">
        New password
      </label>
      <div className="relative">
        <Input
          id="password"
          name="password"
          autoComplete="new-password"
          type={showPass ? "text" : "password"}
          placeholder="New password (min 8 characters)"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          required
          minLength={8}
          className="h-12 bg-background pr-12 md:h-12 md:text-sm"
        />
        <button
          type="button"
          onClick={() => setShowPass((v) => !v)}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground"
          aria-label={showPass ? "Hide password" : "Show password"}
        >
          {showPass ? (
            <EyeOff className="h-4 w-4 stroke-[1.75]" />
          ) : (
            <Eye className="h-4 w-4 stroke-[1.75]" />
          )}
        </button>
      </div>

      <label htmlFor="confirm" className="block text-sm font-medium">
        Confirm new password
      </label>
      <div className="relative">
        <Input
          id="confirm"
          name="confirm"
          autoComplete="new-password"
          type="password"
          placeholder="Repeat new password"
          value={form.confirm}
          onChange={(e) => setForm({ ...form, confirm: e.target.value })}
          required
          className="h-12 bg-background md:h-12 md:text-sm"
        />
        {form.confirm && form.password !== form.confirm && (
          <p className="text-xs text-loss font-normal pt-1">
            Passwords do not match
          </p>
        )}
      </div>

      {/* Submit */}
      <Button
        type="submit"
        className="h-12 w-full rounded-lg text-sm md:h-12"
        loading={loading}
        disabled={!!form.confirm && form.password !== form.confirm}
      >
        {loading ? "Updating..." : "Update password"}
      </Button>

      <div className="pt-2 text-center">
        <Link
          href="/login"
          className="inline-flex items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-accent-foreground transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to login
        </Link>
      </div>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthLayout
      title="Set new password"
      footerLink={{
        text: "Remember your password?",
        actionText: "Login to Tradeio.site",
        href: "/login",
      }}
    >
      <Suspense
        fallback={
          <div className="text-center py-6 text-sm text-muted-foreground">
            Loading...
          </div>
        }
      >
        <ResetPasswordForm />
      </Suspense>
    </AuthLayout>
  );
}
