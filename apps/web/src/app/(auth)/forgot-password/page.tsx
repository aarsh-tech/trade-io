"use client";

import { useState } from "react";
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
import { ArrowLeft, Mail } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { AuthLayout } from "@/components/auth/AuthLayout";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";

const forgotSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
});

export default function ForgotPasswordPage() {
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const { forgotPassword } = useAuth();
  const [loading, setLoading] = useState(false);

  const form = useForm<z.infer<typeof forgotSchema>>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: "" },
  });

  async function handleSubmit(values: z.infer<typeof forgotSchema>) {
    setLoading(true);
    try {
      await forgotPassword(values.email);
      setSentEmail(values.email);
    } catch {
      // toast handled in hook
    } finally {
      setLoading(false);
    }
  }

  const sent = Boolean(sentEmail);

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
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="block text-sm font-medium text-foreground">
                    Email address
                  </FormLabel>
                  <FormControl>
                    <Input
                      type="email"
                      placeholder="you@example.com"
                      autoComplete="email"
                      className="h-12 bg-background md:h-12 md:text-sm"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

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
        </Form>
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
              <span className="font-medium text-foreground">{sentEmail}</span>.
            </p>
          </div>

          <div className="pt-2 space-y-3">
            <Button
              variant="outline"
              className="w-full h-12 md:h-12 border-input text-foreground/80 font-medium rounded-lg text-xs hover:bg-muted cursor-pointer"
              onClick={() => setSentEmail(null)}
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
