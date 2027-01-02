"use client";

import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuthStore } from "@/store";
import { Lock, User, Shield, Key, Eye, EyeOff } from "lucide-react";
import { useUser, use2FA } from "@/hooks/useAuth";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";

const profileSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
});

const passwordSchema = z
  .object({
    current: z.string().min(1, "Current password is required"),
    newPassword: z.string().min(8, "New password must be at least 8 characters"),
    confirm: z.string().min(1, "Please confirm your new password"),
  })
  .refine((d) => d.newPassword === d.confirm, {
    message: "New passwords do not match",
    path: ["confirm"],
  });

export default function SettingsPage() {
  const { user, updateUser } = useAuthStore();
  const { updateProfile, isUpdatingProfile, changePassword, isChangingPassword } = useUser();
  const { setup2FA, isSettingUp, verify2FA, isVerifying, disable2FA, isDisabling } = use2FA();

  const [activeTab, setActiveTab] = useState<"profile" | "security">("profile");
  const [confirmDisable2fa, setConfirmDisable2fa] = useState(false);

  const profileForm = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    defaultValues: { name: user?.name || "" },
  });

  useEffect(() => {
    if (user?.name) {
      profileForm.reset({ name: user.name });
    }
  }, [user?.name, profileForm]);

  const passwordForm = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { current: "", newPassword: "", confirm: "" },
  });

  const [showPasswords, setShowPasswords] = useState({
    current: false,
    newPassword: false,
    confirm: false,
  });

  const toggleShowPassword = (field: "current" | "newPassword" | "confirm") => {
    setShowPasswords((prev) => ({ ...prev, [field]: !prev[field] }));
  };

  const [qrCode, setQrCode] = useState<string | null>(null);
  const [setup2faCode, setSetup2faCode] = useState("");

  const handleProfileUpdate = async (values: z.infer<typeof profileSchema>) => {
    try {
      await updateProfile({ name: values.name });
    } catch {
      // error handled in hook
    }
  };

  const handlePasswordUpdate = async (values: z.infer<typeof passwordSchema>) => {
    try {
      await changePassword({
        currentPassword: values.current,
        newPassword: values.newPassword,
      });
      passwordForm.reset({ current: "", newPassword: "", confirm: "" });
      setShowPasswords({ current: false, newPassword: false, confirm: false });
    } catch {
      // error handled in hook
    }
  };

  const onInit2FASetup = async () => {
    const res = await setup2FA();
    setQrCode(res.data.data.qrCode);
  };

  const onVerify2FASetup = async () => {
    await verify2FA(setup2faCode);
    setQrCode(null);
    updateUser({ twoFaEnabled: true });
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto animate-[fade-up_0.4s_ease_both]">
      <div>
        <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">Settings</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Manage your account settings, personal details, and two-factor authentication security
        </p>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as "profile" | "security")}
        className="space-y-5"
      >
        <TabsList className="grid w-full max-w-xs grid-cols-2 h-10">
          <TabsTrigger value="profile" className="gap-2 text-xs">
            <User className="h-3.5 w-3.5" />
            Profile
          </TabsTrigger>
          <TabsTrigger value="security" className="gap-2 text-xs">
            <Lock className="h-3.5 w-3.5" />
            Security &amp; 2FA
          </TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="mt-0 space-y-6">
          <Card className="border-border/90 bg-card rounded-lg">
            <CardHeader>
              <CardTitle>Profile Details</CardTitle>
              <CardDescription>Update your personal information.</CardDescription>
            </CardHeader>
            <CardContent>
              <Form {...profileForm}>
                <form onSubmit={profileForm.handleSubmit(handleProfileUpdate)} className="space-y-4">
                  <FormField
                    control={profileForm.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold text-foreground/85">Full Name</FormLabel>
                        <FormControl>
                          <Input className="h-10 bg-card text-sm" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm font-semibold text-foreground/85">Email Address</Label>
                      <span className="text-xs text-muted-foreground flex items-center gap-1 font-medium">
                        <Lock className="h-3 w-3 text-muted-foreground" /> Locked
                      </span>
                    </div>
                    <Input
                      type="email"
                      value={user?.email || ""}
                      disabled
                      readOnly
                      className="h-10 bg-muted/90 text-muted-foreground font-mono text-sm"
                    />
                    <p className="text-xs text-muted-foreground">Your account email address cannot be changed.</p>
                  </div>
                  <Button type="submit" disabled={isUpdatingProfile}>
                    {isUpdatingProfile ? "Saving..." : "Save Changes"}
                  </Button>
                </form>
              </Form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="security" className="mt-0 space-y-6">
          <Card className="border-border/90 bg-card rounded-lg">
            <CardHeader>
              <CardTitle>Change Password</CardTitle>
              <CardDescription>Ensure your account is using a long, random password to stay secure.</CardDescription>
            </CardHeader>
            <CardContent>
              <Form {...passwordForm}>
                <form onSubmit={passwordForm.handleSubmit(handlePasswordUpdate)} className="space-y-4">
                  <FormField
                    control={passwordForm.control}
                    name="current"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold text-foreground/85">Current Password</FormLabel>
                        <div className="relative">
                          <FormControl>
                            <Input
                              type={showPasswords.current ? "text" : "password"}
                              className="h-10 bg-card pr-10 text-sm"
                              {...field}
                            />
                          </FormControl>
                          <button
                            type="button"
                            onClick={() => toggleShowPassword("current")}
                            className="absolute right-0 top-0 h-10 w-10 flex items-center justify-center text-muted-foreground hover:text-foreground/75 focus:outline-none transition-colors"
                            aria-label={showPasswords.current ? "Hide current password" : "Show current password"}
                          >
                            {showPasswords.current ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FormField
                      control={passwordForm.control}
                      name="newPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm font-semibold text-foreground/85">New Password</FormLabel>
                          <div className="relative">
                            <FormControl>
                              <Input
                                type={showPasswords.newPassword ? "text" : "password"}
                                className="h-10 bg-card pr-10 text-sm"
                                {...field}
                              />
                            </FormControl>
                            <button
                              type="button"
                              onClick={() => toggleShowPassword("newPassword")}
                              className="absolute right-0 top-0 h-10 w-10 flex items-center justify-center text-muted-foreground hover:text-foreground/75 focus:outline-none transition-colors"
                              aria-label={showPasswords.newPassword ? "Hide new password" : "Show new password"}
                            >
                              {showPasswords.newPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={passwordForm.control}
                      name="confirm"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm font-semibold text-foreground/85">Confirm Password</FormLabel>
                          <div className="relative">
                            <FormControl>
                              <Input
                                type={showPasswords.confirm ? "text" : "password"}
                                className="h-10 bg-card pr-10 text-sm"
                                {...field}
                              />
                            </FormControl>
                            <button
                              type="button"
                              onClick={() => toggleShowPassword("confirm")}
                              className="absolute right-0 top-0 h-10 w-10 flex items-center justify-center text-muted-foreground hover:text-foreground/75 focus:outline-none transition-colors"
                              aria-label={showPasswords.confirm ? "Hide confirm password" : "Show confirm password"}
                            >
                              {showPasswords.confirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <Button type="submit" variant="outline" className="font-semibold" disabled={isChangingPassword}>
                    {isChangingPassword ? "Updating..." : "Update Password"}
                  </Button>
                </form>
              </Form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-accent-foreground" />
                <CardTitle>Two-Factor Authentication</CardTitle>
              </div>
              <CardDescription>Add additional security to your account using 2FA.</CardDescription>
            </CardHeader>
            <CardContent>
              {user?.twoFaEnabled ? (
                <div className="bg-profit-subtle text-profit p-4 rounded-lg flex items-center justify-between border border-profit/30">
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-full bg-profit-subtle flex items-center justify-center">
                      <Shield className="h-4 w-4 text-profit" />
                    </div>
                    <div>
                      <p className="font-semibold text-sm">2FA is Enabled</p>
                      <p className="text-xs opacity-80">Your account is well protected.</p>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    className="border-loss/30 text-loss hover:bg-loss-subtle hover:text-loss"
                    onClick={() => setConfirmDisable2fa(true)}
                    disabled={isDisabling}
                  >
                    {isDisabling ? "Disabling..." : "Disable 2FA"}
                  </Button>
                </div>
              ) : (
                <div className="space-y-4">
                  {!qrCode ? (
                    <Button onClick={onInit2FASetup} disabled={isSettingUp} className="bg-foreground hover:bg-foreground/90 text-background gap-2">
                      <Key className="h-4 w-4" /> {isSettingUp ? "Generating..." : "Setup 2FA"}
                    </Button>
                  ) : (
                    <div className="p-4 border border-border rounded-lg bg-muted/50 space-y-6">
                      <div className="text-center">
                        <p className="text-sm font-semibold text-foreground mb-2">1. Scan this QR Code with your Authenticator App</p>
                        <div className="flex justify-center p-4 bg-card rounded-lg border border-border mx-auto w-fit">
                          <img src={qrCode} alt="2FA QR Code" className="w-40 h-40" />
                        </div>
                      </div>

                      <div className="space-y-3">
                        <p className="text-sm font-semibold text-foreground text-center">2. Enter the 6-digit code</p>
                        <div className="flex gap-2 max-w-[240px] mx-auto">
                          <Input
                            type="text"
                            inputMode="numeric"
                            placeholder="000000"
                            maxLength={6}
                            value={setup2faCode}
                            onChange={(e) => setSetup2faCode(e.target.value.replace(/\D/g, ""))}
                            className="h-12 text-center text-xl tracking-[0.5em] font-mono font-semibold"
                          />
                        </div>
                        <Button onClick={onVerify2FASetup} disabled={isVerifying || setup2faCode.length !== 6} className="w-full max-w-[240px] mx-auto block">
                          {isVerifying ? "Verifying..." : "Verify & Enable"}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmDisable2fa}
        onOpenChange={setConfirmDisable2fa}
        onConfirm={async () => {
          await disable2FA();
          updateUser({ twoFaEnabled: false });
        }}
        title="Disable Two-Factor Authentication?"
        description="Removing 2FA lowers account security for your broker APIs and live trading controls."
        confirmText="Disable 2FA"
        variant="destructive"
      />
    </div>
  );
}
