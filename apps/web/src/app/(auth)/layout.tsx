"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuthStore } from "@/store";

export default function AuthLayoutWrapper({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { isAuthenticated, clearAuth } = useAuthStore();

  useEffect(() => {
    const access =
      typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
    const refresh =
      typeof window !== "undefined" ? localStorage.getItem("refreshToken") : null;
    const hasTokens = !!(access || refresh);

    if (isAuthenticated && hasTokens) {
      router.replace("/dashboard");
    } else if (isAuthenticated && !hasTokens) {
      clearAuth();
    }
  }, [isAuthenticated, clearAuth, router]);

  return <>{children}</>;
}
