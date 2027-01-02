"use client";

import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Eye, EyeOff, ArrowLeft } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { AuthLayout } from "@/components/auth/AuthLayout";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";

const resetSchema = z
  .object({
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirm: z.string().min(1, "Please confirm your new password"),
  })
  .refine((d) => d.password === d.confirm, {
    message: "Passwords do not match",
    path: ["confirm"],
  });

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const { resetPassword } = useAuth();

  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);

  const form = useForm<z.infer<typeof resetSchema>>({
    resolver: zodResolver(resetSchema),
    defaultValues: { password: "", confirm: "" },
  });

  async function handleSubmit(values: z.infer<typeof resetSchema>) {
    if (!token) return;
    setLoading(true);
    try {
      await resetPassword({ token, newPassword: values.password });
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
    <Form {...form}>
      <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="block text-sm font-medium text-foreground">
                New password
              </FormLabel>
              <div className="relative">
                <FormControl>
                  <Input
                    autoComplete="new-password"
                    type={showPass ? "text" : "password"}
                    placeholder="New password (min 8 characters)"
                    className="h-12 bg-background pr-12 md:h-12 md:text-sm"
                    {...field}
                  />
                </FormControl>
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
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="confirm"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="block text-sm font-medium text-foreground">
                Confirm new password
              </FormLabel>
              <FormControl>
                <Input
                  autoComplete="new-password"
                  type="password"
                  placeholder="Repeat new password"
                  className="h-12 bg-background md:h-12 md:text-sm"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Submit */}
        <Button
          type="submit"
          className="h-12 w-full rounded-lg text-sm md:h-12"
          loading={loading}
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
    </Form>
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
