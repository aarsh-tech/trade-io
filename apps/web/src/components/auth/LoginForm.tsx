"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
import { ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck } from "lucide-react";
import { useAuthStore } from "@/store";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { AuthLayout } from "@/components/auth/AuthLayout";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
  totpCode: z.string().optional(),
});

type LoginValues = z.infer<typeof loginSchema>;

export function LoginForm() {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [showPass, setShowPass] = useState(false);
  const { login, isLoggingIn } = useAuth();
  const [show2fa, setShow2fa] = useState(false);

  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "", totpCode: "" },
  });

  async function handleSubmit(values: LoginValues) {
    if (show2fa && (!values.totpCode || !/^\d{6}$/.test(values.totpCode))) {
      form.setError("totpCode", { message: "Enter the 6-digit authenticator code" });
      return;
    }
    try {
      if (typeof window !== "undefined") {
        localStorage.removeItem("accessToken");
        localStorage.removeItem("refreshToken");
      }
      const { data } = await login({
        email: values.email,
        password: values.password,
        totpCode: values.totpCode ?? "",
      });
      if (data.data.requireTotp) {
        setShow2fa(true);
        return;
      }
      setAuth(data.data.user, data.data.accessToken, data.data.refreshToken);
      if (typeof window !== "undefined") {
        sessionStorage.setItem("tradeio_show_risk_disclosure_login", "true");
      }
      toast.success("Welcome back!", { description: data.data.user.email });
      router.replace("/dashboard");
    } catch (err: any) {
      toast.error(
        err?.response?.data?.message ||
          err?.response?.data?.error ||
          "Login failed. Please check your credentials.",
      );
    }
  }

  return (
    <AuthLayout
      showLeftPanel
      title={show2fa ? "Verify your identity" : "Welcome back"}
      subtitle={
        show2fa
          ? "Enter the six-digit code from your authenticator app."
          : "Sign in to manage your automated strategies, RMS guardrails, and P&L ledger."
      }
    >
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(handleSubmit)}
          className="space-y-5"
          aria-busy={isLoggingIn}
        >
          <fieldset
            disabled={isLoggingIn}
            className="space-y-4 disabled:opacity-70"
          >
            <legend className="sr-only">
              {show2fa ? "Two-factor authentication" : "Sign in credentials"}
            </legend>
            {!show2fa ? (
              <>
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Email address
                      </FormLabel>
                      <div className="relative">
                        <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                        <FormControl>
                          <Input
                            type="email"
                            autoComplete="email"
                            placeholder="you@example.com"
                            className="h-11 bg-background pl-10 md:h-11 md:text-sm"
                            {...field}
                          />
                        </FormControl>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center justify-between gap-3">
                        <FormLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Password
                        </FormLabel>
                        <Link
                          href="/forgot-password"
                          className="text-xs font-medium text-primary underline-offset-4 hover:underline"
                        >
                          Forgot password?
                        </Link>
                      </div>
                      <div className="relative">
                        <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                        <FormControl>
                          <Input
                            type={showPass ? "text" : "password"}
                            autoComplete="current-password"
                            placeholder="Enter your password"
                            className="h-11 bg-background pl-10 pr-12 md:h-11 md:text-sm"
                            {...field}
                          />
                        </FormControl>
                        <button
                          type="button"
                          onClick={() => setShowPass((v) => !v)}
                          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground"
                          aria-label={showPass ? "Hide password" : "Show password"}
                          aria-pressed={showPass}
                        >
                          {showPass ? (
                            <EyeOff className="h-4 w-4" aria-hidden />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden />
                          )}
                        </button>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </>
            ) : (
              <FormField
                control={form.control}
                name="totpCode"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      6-Digit Authentication Code
                    </FormLabel>
                    <FormControl>
                      <Input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder="000000"
                        autoFocus
                        className="h-12 bg-background text-center font-mono text-lg tracking-[0.45em]"
                        {...field}
                        onChange={(e) => field.onChange(e.target.value.replace(/\D/g, ""))}
                      />
                    </FormControl>
                    <FormMessage />
                    <button
                      type="button"
                      onClick={() => {
                        setShow2fa(false);
                        form.setValue("totpCode", "");
                      }}
                      className="min-h-10 text-xs font-medium text-primary underline-offset-4 hover:underline"
                    >
                      &larr; Back to password
                    </button>
                  </FormItem>
                )}
              />
            )}
          </fieldset>

          <Button
            type="submit"
            className="h-11 w-full rounded-lg text-sm font-semibold shadow-xs"
            loading={isLoggingIn}
          >
            {isLoggingIn
              ? "Signing in..."
              : show2fa
                ? "Verify and sign in"
                : "Sign in to terminal"}
            {!isLoggingIn && <ArrowRight className="h-4 w-4" aria-hidden />}
          </Button>

          <div className="flex items-center justify-center gap-2 border-t border-line-subtle pt-4 text-center text-xs text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 text-profit shrink-0" aria-hidden />
            <span>Encrypted session &middot; Access provisioned by your administrator</span>
          </div>
        </form>
      </Form>
    </AuthLayout>
  );
}
