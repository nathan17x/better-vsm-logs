"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CircleAlert, CircleCheck, Loader2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { SERVER_IDS, type ServerId, type ServerSettings, type TestResult } from "@/lib/vsm/types";

type Form = ServerSettings & { password: string };
type Forms = Record<ServerId, Form>;

const TITLES: Record<ServerId, { title: string; description: string }> = {
  primary: { title: "Primary server", description: "Shown first when you open the app." },
  secondary: { title: "Secondary server", description: "Followed at the same time. Leave blank if you don't need it." },
};

const toForms = (c: Record<ServerId, ServerSettings>): Forms => ({
  primary: { ...c.primary, password: "" },
  secondary: { ...c.secondary, password: "" },
});

async function send<T>(url: string, method: string, body: unknown): Promise<{ ok: boolean; body: T }> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, body: await res.json() };
}

export function ConfigForm() {
  const [forms, setForms] = useState<Forms | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ServerId, string>>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((c) => setForms(toForms(c)))
      .catch(() => setNotice({ ok: false, text: "Couldn't load the settings. Reload the page to try again." }));
  }, []);

  const save = async () => {
    setSaving(true);
    setErrors({});
    setNotice(null);
    try {
      const res = await send<Record<ServerId, ServerSettings> & { errors?: typeof errors; error?: string }>("/api/config", "PUT", forms);
      if (res.ok) {
        setForms(toForms(res.body));
        setNotice({ ok: true, text: "Saved" });
      } else {
        setErrors(res.body.errors ?? {});
        setNotice({ ok: false, text: res.body.error ?? "Not saved. Fix the problems above first." });
      }
    } catch {
      setNotice({ ok: false, text: "Not saved: the app isn't responding." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <header className="mb-6 flex items-center gap-3">
        <Link
          href="/"
          title="Back to the log"
          aria-label="Back to the log"
          className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
        >
          <ArrowLeft />
        </Link>
        <h1 className="font-[Helvetica_Neue,Helvetica,Arial,sans-serif] text-base font-bold tracking-tight italic">VSM Servers</h1>
      </header>

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (forms) save();
        }}
      >
        {forms &&
          SERVER_IDS.map((id) => (
            <ServerCard
              key={id}
              id={id}
              form={forms[id]}
              error={errors[id]}
              onChange={(patch) => {
                setForms({ ...forms, [id]: { ...forms[id], ...patch } });
                setNotice(null);
              }}
            />
          ))}
        {(forms || notice) && (
          <div className="flex items-center gap-3">
            {forms && (
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 className="animate-spin" />}
                Save
              </Button>
            )}
            {notice && <Message ok={notice.ok}>{notice.text}</Message>}
          </div>
        )}
      </form>
    </div>
  );
}

function ServerCard({
  id,
  form,
  error,
  onChange,
}: {
  id: ServerId;
  form: Form;
  error?: string;
  onChange: (patch: Partial<Form>) => void;
}) {
  const [test, setTest] = useState<TestResult | "running" | null>(null);

  const change = (patch: Partial<Form>) => {
    setTest(null);
    onChange(patch);
  };

  const run = async () => {
    setTest("running");
    try {
      setTest((await send<TestResult>("/api/config/test", "POST", { id, server: form })).body);
    } catch {
      setTest({ ok: false, message: "The app isn't responding" });
    }
  };

  const field = (key: "address" | "folder" | "username" | "password", label: string, placeholder: string, hint?: string) => (
    <div className="space-y-1.5">
      <label htmlFor={`${id}-${key}`} className="text-xs font-medium">
        {label}
      </label>
      <Input
        id={`${id}-${key}`}
        type={key === "password" ? "password" : "text"}
        autoComplete={key === "password" ? "new-password" : "off"}
        spellCheck={false}
        value={form[key]}
        placeholder={placeholder}
        aria-describedby={hint ? `${id}-${key}-hint` : undefined}
        onChange={(e) => change({ [key]: e.target.value })}
        className="font-mono text-xs"
      />
      {hint && (
        <p id={`${id}-${key}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );

  const filled = Boolean(form.address || form.folder || form.username || form.password);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{TITLES[id].title}</CardTitle>
        <CardDescription>{TITLES[id].description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid items-start gap-4 sm:grid-cols-2">
          {field("address", "Address", "10.0.0.10", "IP or host name")}
          {field("folder", "Log folder", "Logs\\VSM", "Share name, then any subfolders")}
          {field("username", "Username", "DOMAIN\\vsmreader", "A read-only account is enough")}
          {field("password", "Password", form.hasPassword ? "saved" : "", form.hasPassword ? "Leave blank to keep the saved one" : undefined)}
        </div>
        <div className="flex min-h-8 flex-wrap items-center gap-3">
          <Button type="button" variant="outline" size="sm" disabled={!filled || test === "running"} onClick={run}>
            {test === "running" && <Loader2 className="animate-spin" />}
            Test connection
          </Button>
          {filled && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => change({ address: "", folder: "", username: "", password: "", hasPassword: false })}
            >
              Clear
            </Button>
          )}
          {error ? (
            <Message ok={false}>{error}</Message>
          ) : (
            test &&
            test !== "running" && (
              <Message ok={test.ok}>
                {test.message}
                {test.file && (
                  <span className="block font-mono text-muted-foreground">
                    {test.file}
                    {test.size != null && ` · ${(test.size / 1024 / 1024).toFixed(1)} MB`}
                    {test.lastEntry && ` · last entry ${test.lastEntry}`}
                  </span>
                )}
              </Message>
            )
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Message({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  const Icon = ok ? CircleCheck : CircleAlert;
  return (
    <div role="status" className={cn("flex min-w-0 items-start gap-1.5 text-xs", ok ? "text-emerald-400" : "text-rose-400")}>
      <Icon className="mt-px size-3.5 shrink-0" />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}
