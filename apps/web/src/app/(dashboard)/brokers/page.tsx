"use client";

import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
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
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { Plug, Plus, X, CheckCircle2, RefreshCcw, Trash2, Server, Copy, Check, ExternalLink, Activity, AlertTriangle, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import Link from "next/link";

import { useBrokers } from "@/hooks/useBrokers";
import { useAuthStore, type StaticIpEntitlement } from "@/store";
import { brokerApi, subscriptionApi } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { BROKER_KEYS } from "@/hooks/useBrokers";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";

const BROKERS_CONFIG = [
  { key: "ZERODHA", name: "Zerodha", logo: "Z", color: "hsl(var(--primary))", desc: "Kite Connect API" },
];

const brokerConnectSchema = z.object({
  clientId: z.string().trim().min(2, "Client ID is required"),
  apiKey: z.string().trim().min(4, "API Key is required"),
  apiSecret: z.string().trim().min(4, "API Secret is required"),
  password: z.string().optional(),
  totpSecret: z.string().optional(),
});

const byoProxySchema = z.object({
  assignedStaticIp: z.string().trim().min(7, "Enter a valid IPv4/IPv6 static IP"),
  proxyUrl: z.string().trim().optional(),
  staticIpLabel: z.string().trim().optional(),
});

type BrokerConnectValues = z.infer<typeof brokerConnectSchema>;
type ByoProxyValues = z.infer<typeof byoProxySchema>;

export default function BrokersPage() {
  const queryClient = useQueryClient();
  const { user, updateUser } = useAuthStore();
  const { brokers, isLoading, connect, isConnecting, disconnect } = useBrokers();
  const [showModal, setShowModal] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [selectedBroker, setSelectedBroker] = useState<typeof BROKERS_CONFIG[0] | null>(null);
  const [staticIpInfo, setStaticIpInfo] = useState<StaticIpEntitlement | null>(
    user?.entitlement?.staticIp ?? null
  );
  const [copiedIp, setCopiedIp] = useState(false);
  const [testingAccountId, setTestingAccountId] = useState<string | null>(null);
  const [byoAccount, setByoAccount] = useState<any | null>(null);
  const [savingByo, setSavingByo] = useState(false);

  const brokerForm = useForm<BrokerConnectValues>({
    resolver: zodResolver(brokerConnectSchema),
    defaultValues: { apiKey: "", apiSecret: "", clientId: "", password: "", totpSecret: "" },
  });

  const byoForm = useForm<ByoProxyValues>({
    resolver: zodResolver(byoProxySchema),
    defaultValues: { assignedStaticIp: "", proxyUrl: "", staticIpLabel: "" },
  });

  useEffect(() => {
    subscriptionApi
      .me()
      .then((res) => {
        const d = res.data?.data;
        if (d?.entitlement) {
          updateUser({ entitlement: d.entitlement });
          if (d.entitlement.staticIp) setStaticIpInfo(d.entitlement.staticIp);
        }
      })
      .catch(() => {});
  }, [updateUser]);

  const effectiveStaticIp = staticIpInfo?.effectiveIp ?? null;
  const isServerDirect = staticIpInfo?.mode === "SERVER_DIRECT";

  async function handleTestStaticIp(accountId: string) {
    setTestingAccountId(accountId);
    try {
      const res = await brokerApi.testStaticIp(accountId);
      const r = res.data?.data;
      if (r?.ok) {
        toast.success(`Static IP reachable (${r.latencyMs}ms via ${r.protocol})`);
      } else {
        toast.error(r?.error || "Static IP proxy test failed");
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Could not test static IP tunnel");
    } finally {
      setTestingAccountId(null);
    }
  }

  function openByoModal(acc: any) {
    setByoAccount(acc);
    byoForm.reset({
      assignedStaticIp: acc.assignedStaticIp || "",
      proxyUrl: "",
      staticIpLabel: acc.staticIpLabel || "BYO Static IP Proxy",
    });
  }

  async function handleSaveByo(values: ByoProxyValues) {
    if (!byoAccount) return;
    if (!values.proxyUrl?.trim() && !byoAccount.hasProxyConfigured) {
      byoForm.setError("proxyUrl", { message: "Proxy URL is required" });
      return;
    }
    setSavingByo(true);
    try {
      await brokerApi.updateStaticIp(byoAccount.id, {
        assignedStaticIp: values.assignedStaticIp,
        proxyUrl: values.proxyUrl?.trim() || undefined,
        staticIpLabel: values.staticIpLabel?.trim() || undefined,
      });
      toast.success("Updated BYO Static IP proxy");
      await queryClient.invalidateQueries({ queryKey: BROKER_KEYS.list() });
      const subRes = await subscriptionApi.me().catch(() => null);
      if (subRes?.data?.data?.entitlement) {
        updateUser({ entitlement: subRes.data.data.entitlement });
        setStaticIpInfo(subRes.data.data.entitlement.staticIp);
      }
      setByoAccount(null);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to update BYO static IP");
    } finally {
      setSavingByo(false);
    }
  }

  function openConnect(broker: typeof BROKERS_CONFIG[0]) {
    setSelectedBroker(broker);
    brokerForm.reset({ apiKey: "", apiSecret: "", clientId: "", password: "", totpSecret: "" });
    setShowModal(true);
  }

  async function handleConnect(values: BrokerConnectValues) {
    if (!selectedBroker) return;

    try {
      await connect({
        broker: selectedBroker.key as any,
        apiKey: values.apiKey,
        apiSecret: values.apiSecret,
        clientId: values.clientId,
        password: values.password ?? "",
        totpSecret: values.totpSecret ?? "",
      });
      setShowModal(false);
    } catch {
      // toast in hook
    }
  }

  function askDisconnect(id: string) {
    setPendingDeleteId(id);
    setShowConfirm(true);
  }

  async function handleDisconnect() {
    if (pendingDeleteId) {
      await disconnect(pendingDeleteId);
      setPendingDeleteId(null);
    }
  }

  return (
    <div className="space-y-6 animate-[fade-up_0.4s_ease_both]">
      <div>
        <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">Broker Accounts</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Connect your broker APIs to enable live trading
        </p>
      </div>

      {/* Connected accounts */}
      {/* Connected accounts */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[1, 2].map((i) => <Skeleton key={i} className="h-40 rounded-lg" />)}
        </div>
      ) : brokers.length > 0 ? (
        <div>
          <h2 className="text-sm font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider mb-3">
            Connected
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {brokers.map((acc: any) => {
              const config = BROKERS_CONFIG.find(b => b.key === acc.broker) || BROKERS_CONFIG[0];
              return (
                <Card key={acc.id} className="relative">
                  <div className="absolute top-0 left-0 right-0 h-1 rounded-t-lg" style={{ background: config.color }} />
                  <CardContent className="pt-5">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-3">
                        <div
                          className="h-10 w-10 rounded-lg flex items-center justify-center text-primary-foreground font-semibold text-lg"
                          style={{ background: config.color }}
                        >
                          {config.logo}
                        </div>
                        <div>
                          <p className="font-semibold text-foreground">{config.name}</p>
                          <p className="text-xs text-muted-foreground">
                            Client: {acc.clientId}
                          </p>
                        </div>
                      </div>
                      <Badge variant="running" dot>Active</Badge>
                    </div>
                    <div className="text-xs font-medium mb-3">
                      {acc.tokenExpiry ? (
                        new Date(acc.tokenExpiry) < new Date() ? (
                          <span className="text-loss flex items-center gap-1">
                            <X className="h-3 w-3" /> Session expired
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            Expires: {new Date(acc.tokenExpiry).toLocaleString("en-IN", {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </span>
                        )
                      ) : (
                        <span className="text-warn font-semibold italic">Not logged in today</span>
                      )}
                    </div>

                    {/* Account Static IP Routing Status */}
                    <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 mb-3 flex items-center justify-between gap-2 text-[11px]">
                      <div className="min-w-0">
                        <p className="text-muted-foreground font-medium">Static IP Routing</p>
                        <p className="font-mono font-semibold text-foreground truncate">
                          {acc.staticIpMode === "SERVER_DIRECT"
                            ? `${effectiveStaticIp || "Server Direct"} (Direct)`
                            : acc.assignedStaticIp
                              ? acc.assignedStaticIp
                              : "Pending Assignment"}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {(acc.hasProxyConfigured || acc.staticIpMode === "SERVER_DIRECT") && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={testingAccountId === acc.id}
                            onClick={() => handleTestStaticIp(acc.id)}
                            className="h-7 px-2 text-[11px] gap-1"
                          >
                            <Activity className={cn("h-3 w-3", testingAccountId === acc.id && "animate-pulse")} />
                            Test IP
                          </Button>
                        )}
                        {acc.staticIpMode !== "DEDICATED_MANAGED" && acc.staticIpMode !== "SERVER_DIRECT" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label="Configure BYO static IP"
                            onClick={() => openByoModal(acc)}
                            className="h-7 w-7 p-0"
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="flex gap-2 items-center">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 h-9 gap-2 text-foreground/75 bg-card border-border hover:bg-muted/50 hover:border-primary/30 transition-all rounded-lg"
                        asChild
                      >
                        <Link href="/portfolio" className="flex items-center gap-2">
                          <RefreshCcw className="h-3.5 w-3.5 text-accent-foreground" />
                          <span className="font-semibold text-xs">Renew Token</span>
                        </Link>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon" aria-label="Disconnect broker account"
                        className="text-muted-foreground hover:text-loss hover:bg-loss-subtle h-9 w-9 rounded-lg transition-colors"
                        onClick={() => askDisconnect(acc.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="p-8 border-2 border-dashed border-border rounded-lg text-center bg-muted/25">
          <Plug className="h-10 w-10 text-muted-foreground/50 mx-auto mb-3" />
          <p className="text-muted-foreground text-sm font-medium">No brokers connected yet</p>
        </div>
      )}

      {/* Available brokers */}
      <div>
        <h2 className="text-sm font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider mb-3">
          Available Brokers
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {BROKERS_CONFIG.map((b) => {
            const isConnected = brokers.some((c: any) => c.broker === b.key);
            return (
              <Card
                key={b.key}
                className={cn(
                  "transition-all",
                  isConnected ? "opacity-60 grayscale-[0.5]" : "cursor-pointer  hover:shadow-md"
                )}
                onClick={() => !isConnected && openConnect(b)}
              >
                <CardContent className="flex flex-col items-center text-center gap-3 py-8">
                  <div
                    className="h-14 w-14 rounded-lg flex items-center justify-center text-primary-foreground font-semibold text-2xl"
                    style={{ background: b.color }}
                  >
                    {b.logo}
                  </div>
                  <div>
                    <p className="font-semibold text-foreground">{b.name}</p>
                    <p className="text-xs text-muted-foreground">{b.desc}</p>
                  </div>
                  {isConnected ? (
                    <Badge variant="running" dot>Connected</Badge>
                  ) : (
                    <Button size="sm" variant="outline" className="gap-1 border-border bg-card text-foreground/75 hover:bg-muted/50">
                      <Plus className="h-3 w-3" /> Connect
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Static IP Onboarding Box */}
      <Card className={cn("border", effectiveStaticIp ? "border-primary/30 bg-brand-subtle/20" : "border-warn/50 bg-warn-subtle/25")}>
        <CardContent className="py-4 px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              {effectiveStaticIp ? (
                <Server className="h-4 w-4 text-primary" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-warn" />
              )}
              {isServerDirect
                ? "Kite Connect Static IP (Owner Server Direct)"
                : effectiveStaticIp
                  ? "Your Dedicated Kite Connect Static IP"
                  : "Dedicated Static IP Required for Live Orders"}
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed max-w-2xl">
              {effectiveStaticIp ? (
                <>
                  Zerodha requires 1 unique Static IP per developer account. Whitelist <strong className="text-foreground">only your assigned IP</strong> below inside{" "}
                  <strong className="text-foreground">developers.kite.trade &rarr; App Settings &rarr; IP Whitelist</strong>.
                </>
              ) : (
                <>
                  Zerodha rejects duplicate IPs across users. Every Live plan includes a dedicated Static IP proxy — contact Admin after activation to provision yours, or configure a BYO proxy on a connected Zerodha card.
                </>
              )}
            </p>
          </div>

          {effectiveStaticIp ? (
            <div className="flex items-center gap-2 shrink-0 bg-card border border-border rounded-lg px-3 py-2">
              <code className="font-mono text-xs sm:text-sm font-semibold text-foreground">{effectiveStaticIp}</code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(effectiveStaticIp);
                  setCopiedIp(true);
                  toast.success("Static IP copied");
                  setTimeout(() => setCopiedIp(false), 2000);
                }}
                className="h-7 px-2.5 gap-1 text-xs"
              >
                {copiedIp ? <Check className="h-3.5 w-3.5 text-profit" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedIp ? "Copied" : "Copy IP"}
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="outline" asChild className="shrink-0">
              <Link href="/subscription">View Plans &amp; Static IP</Link>
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Connect modal */}
      <Dialog open={showModal} onOpenChange={setShowModal}>
        <DialogContent className="p-0 border-border overflow-hidden w-[calc(100%-2rem)] sm:max-w-[440px] rounded-lg max-h-[90vh] overflow-y-auto gap-0">
          <DialogTitle className="sr-only">Connect Broker Account</DialogTitle>
          <DialogDescription className="sr-only">Link your trading account securely</DialogDescription>
          {selectedBroker && (
            <>
              {/* Header */}
              <div className="px-7 py-6 border-b border-border flex justify-between bg-muted/25">
                <div className="flex items-center gap-4">
                  <div
                    className="h-11 w-11 rounded-lg flex items-center justify-center text-primary-foreground font-semibold text-lg"
                    style={{ background: selectedBroker.color }}
                  >
                    {selectedBroker.logo}
                  </div>
                  <div>
                    <h3 className="text-lg font-semibold text-foreground leading-tight">Connect {selectedBroker.name}</h3>
                    <p className="text-xs text-muted-foreground font-medium">Link your trading account securely</p>
                  </div>
                </div>
              </div>

              {/* Content */}
              <div className="p-7">
                <Form {...brokerForm}>
                  <form onSubmit={brokerForm.handleSubmit(handleConnect)} className="space-y-5">
                    <div className="space-y-4 pt-1">
                      <FormField
                        control={brokerForm.control}
                        name="clientId"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                              Client ID
                            </FormLabel>
                            <FormControl>
                              <Input
                                className="border-border bg-muted/50 hover:bg-card focus:bg-card h-11 text-foreground placeholder:text-muted-foreground rounded-lg"
                                placeholder="e.g. AB1234"
                                {...field}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <FormField
                        control={brokerForm.control}
                        name="apiKey"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                              API Key
                            </FormLabel>
                            <FormControl>
                              <Input
                                className="border-border bg-muted/50 hover:bg-card focus:bg-card h-11 text-foreground placeholder:text-muted-foreground rounded-lg"
                                placeholder="Your App API Key"
                                {...field}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <FormField
                        control={brokerForm.control}
                        name="apiSecret"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                              API Secret
                            </FormLabel>
                            <FormControl>
                              <Input
                                type="password"
                                className="border-border bg-muted/50 hover:bg-card focus:bg-card h-11 text-foreground placeholder:text-muted-foreground rounded-lg"
                                placeholder="••••••••••••••••"
                                {...field}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      {selectedBroker.key === "ANGEL" && (
                        <>
                          <FormField
                            control={brokerForm.control}
                            name="password"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                                  Trading Password
                                </FormLabel>
                                <FormControl>
                                  <Input
                                    type="password"
                                    className="border-border bg-muted/50 hover:bg-card focus:bg-card h-11 text-foreground placeholder:text-muted-foreground rounded-lg"
                                    placeholder="Your Angel Login Password"
                                    {...field}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={brokerForm.control}
                            name="totpSecret"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                                  TOTP Secret Key
                                </FormLabel>
                                <FormControl>
                                  <Input
                                    className="border-border bg-muted/50 hover:bg-card focus:bg-card h-11 text-foreground placeholder:text-muted-foreground rounded-lg"
                                    placeholder="The secret key from QR code"
                                    {...field}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </>
                      )}
                    </div>

                    {selectedBroker.key === "ZERODHA" && (
                      <div className="p-3.5 rounded-lg bg-brand-subtle/70 border border-primary/80 text-xs space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-accent-foreground">Kite Developer App Settings:</span>
                          <a
                            href="https://developers.kite.trade/apps"
                            target="_blank"
                            rel="noreferrer"
                            className="text-[11px] font-semibold text-accent-foreground hover:underline inline-flex items-center gap-1"
                          >
                            <span>Open Console</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-foreground/75 font-medium">
                            <span>Redirect URL:</span>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText("https://api.tradeio.site/v1/brokers/callback/zerodha");
                                toast.success("Copied Redirect URL!");
                              }}
                              className="text-accent-foreground hover:underline font-semibold text-[11px] cursor-pointer"
                            >
                              Copy
                            </button>
                          </div>
                          <p className="font-mono text-[11px] bg-card p-2 rounded-lg border border-border truncate select-all text-foreground">
                            https://api.tradeio.site/v1/brokers/callback/zerodha
                          </p>
                        </div>
                        <div className="rounded-lg border border-primary/30 bg-card/70 p-2.5 space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-accent-foreground">
                            <span>Primary Static IP:</span>
                            {effectiveStaticIp ? (
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(effectiveStaticIp);
                                  toast.success("Copied Static IP!");
                                }}
                                className="text-accent-foreground hover:underline font-semibold cursor-pointer"
                              >
                                Copy {effectiveStaticIp}
                              </button>
                            ) : (
                              <span className="text-warn">Pending Assignment</span>
                            )}
                          </div>
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            {effectiveStaticIp ? (
                              <>
                                Whitelist <strong className="font-mono text-foreground">{effectiveStaticIp}</strong> in your Kite Connect App settings.
                              </>
                            ) : (
                              <>
                                Your dedicated Static IP will appear here once provisioned on your Live plan (or enter a BYO proxy after connecting).
                              </>
                            )}
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="flex items-start gap-3 p-4 rounded-lg bg-muted/50 border border-border">
                      <div className="pt-0.5 text-muted-foreground">🔒</div>
                      <p className="text-[11.5px] leading-relaxed text-foreground/75 font-medium">
                        Credentials are encrypted with bank-grade AES-256-GCM. We never store them in plain text or share them with third parties.
                      </p>
                    </div>

                    <div className="flex gap-3 pt-3">
                      <Button
                        variant="outline"
                        className="flex-1 h-12 rounded-lg border-border text-foreground/75 font-semibold hover:bg-muted/50"
                        onClick={() => setShowModal(false)}
                        type="button"
                      >
                        Cancel
                      </Button>
                      <Button
                        className="flex-1 h-12 rounded-lg text-primary-foreground font-semibold transition-all hover:opacity-90 shadow-md"
                        style={{ backgroundColor: selectedBroker.color }}
                        disabled={isConnecting}
                        type="submit"
                      >
                        {isConnecting ? "Connecting..." : (
                          <><CheckCircle2 className="h-5 w-5 mr-2" /> Connect Account</>
                        )}
                      </Button>
                    </div>
                  </form>
                </Form>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={showConfirm}
        onOpenChange={setShowConfirm}
        onConfirm={handleDisconnect}
        title="Disconnect Broker?"
        description="Are you sure you want to disconnect this broker account? You will need to reconnect it to resume trading."
        confirmText="Disconnect"
        variant="destructive"
      />

      {/* BYO Static IP Proxy Dialog */}
      <Dialog open={Boolean(byoAccount)} onOpenChange={(open) => !open && setByoAccount(null)}>
        <DialogContent className="sm:max-w-md p-6">
          <DialogTitle className="text-base font-semibold">
            Configure BYO Static IP Proxy
          </DialogTitle>
          <DialogDescription className="text-xs">
            Enter the static IP whitelisted in your Kite Connect App and your HTTP CONNECT or SOCKS5 proxy URL.
          </DialogDescription>
          <Form {...byoForm}>
            <form onSubmit={byoForm.handleSubmit(handleSaveByo)} className="space-y-4 pt-2">
              <FormField
                control={byoForm.control}
                name="assignedStaticIp"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">Whitelisted Static IP</FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. 103.xx.xx.xx" className="font-mono text-xs" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={byoForm.control}
                name="proxyUrl"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">Proxy URL (Encrypted)</FormLabel>
                    <FormControl>
                      <Input
                        type="password"
                        placeholder={
                          byoAccount?.hasProxyConfigured
                            ? "Leave blank to keep existing proxy URL"
                            : "http://user:pass@ip:port or socks5://user:pass@ip:port"
                        }
                        className="font-mono text-xs"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={byoForm.control}
                name="staticIpLabel"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">Label (Optional)</FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. Home Relay / StaticIP.in" className="text-xs" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setByoAccount(null)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={savingByo}>
                  {savingByo ? "Saving..." : "Save Proxy"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
