"use client";

import { useEffect, useState } from "react";

import Link from "next/link";

import { ArrowDown, ArrowUp, Loader2, Save } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { type CollaborationConfig, collaborationConfig, DEFAULT_COLLABORATION } from "@/lib/llm-collaboration";
import { MOCK } from "@/lib/mock/enabled";
import type { LLMProfile } from "@/lib/types";

export function CollaborationPanel({ profiles }: { profiles: LLMProfile[] }) {
  const [config, setConfig] = useState<CollaborationConfig>(DEFAULT_COLLABORATION);
  const [loading, setLoading] = useState(!MOCK);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly retries loading the saved configuration.
  useEffect(() => {
    if (MOCK) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    collaborationConfig()
      .then((value) => {
        if (!cancelled) {
          setConfig(value);
          setLoaded(true);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const selected = config.profile_ids;
  function select(id: number, checked: boolean) {
    setConfig((previous) => {
      const ids = checked ? [...previous.profile_ids, id] : previous.profile_ids.filter((item) => item !== id);
      return { ...previous, profile_ids: ids, max_calls: Math.max(previous.max_calls, ids.length * 2 + 1) };
    });
  }
  function move(index: number, delta: number) {
    setConfig((previous) => {
      const ids = [...previous.profile_ids];
      [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
      return { ...previous, profile_ids: ids };
    });
  }
  async function save() {
    if (saving || MOCK || !loaded) return;
    setSaving(true);
    setError("");
    try {
      setConfig(await collaborationConfig(config));
      toast.success(t("LLM team saved. Changes apply to the next request."));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  const disabled = MOCK || loading || saving || !loaded;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("LLM collaboration team")}</CardTitle>
        <p className="text-muted-foreground text-sm">
          {t(
            "Selected profiles contribute in parallel, review peers and synthesize one Blueprint. Unavailable providers hand off to the next capable member.",
          )}
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        {MOCK && (
          <p role="status">
            {t("Demo mode cannot save API keys or enable a live team. Start the real backend to configure providers.")}
          </p>
        )}
        {error && (
          <div role="alert" className="space-y-2 text-destructive text-sm">
            <p>{error}</p>
            <Button variant="outline" onClick={() => setRefresh((n) => n + 1)}>
              {t("Retry")}
            </Button>
          </div>
        )}
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <Label htmlFor="collaboration-enabled">
            {t("Use the team for Blueprint analysis and product assistance")}
          </Label>
          <Switch
            id="collaboration-enabled"
            checked={config.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => setConfig((previous) => ({ ...previous, enabled }))}
          />
        </div>
        <p className="text-muted-foreground text-sm">
          {t(
            "Enabling sends bounded website evidence and assistant questions to the selected providers. API keys stay encrypted on the backend. Safety and authorization concerns pause the run across all providers.",
          )}
        </p>
        <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <div className="space-y-1">
            <Label htmlFor="team-task-defaults">{t("Also use this team for new BombAI engine tasks")}</Label>
            <p className="text-muted-foreground text-xs">
              {t(
                "Observation and attack tasks inherit this profile chain and worker rotation. Task evidence is sent to these providers. Existing tasks and explicit model selections keep their settings; scope and approvals still apply.",
              )}
            </p>
          </div>
          <Switch
            id="team-task-defaults"
            checked={config.use_for_tasks ?? false}
            disabled={disabled || !config.enabled}
            onCheckedChange={(use_for_tasks) => setConfig((previous) => ({ ...previous, use_for_tasks }))}
          />
        </div>
        <fieldset disabled={disabled} className="space-y-2">
          <legend className="mb-2 font-medium text-sm">{t("Team members")}</legend>
          {profiles.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t("Create a model profile above, enter its API key and test the connection first.")}
            </p>
          )}
          {profiles.map((profile) => {
            const id = Number(profile.id);
            const checked = selected.includes(id);
            const available = profile.format === "ollama" || !!profile.api_key_hint;
            return (
              <label key={profile.id} className="flex items-center gap-3 rounded-md border p-3 text-sm">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && (!available || selected.length >= 16)}
                  onChange={(event) => select(id, event.target.checked)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{profile.name}</span>
                  <span className="break-all font-mono text-muted-foreground text-xs">{profile.model}</span>
                </span>
                {!available && <span>{t("No Key configured")}</span>}
              </label>
            );
          })}
        </fieldset>
        {selected.length > 0 && (
          <div className="space-y-2">
            <p className="font-medium text-sm">{t("Fallback order")}</p>
            {selected.map((id, index) => (
              <div key={id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">
                  {index + 1}.{" "}
                  {profiles.find((profile) => Number(profile.id) === id)?.name ?? `${t("Missing profile")} ${id}`}
                </span>
                <Button
                  size="icon"
                  variant="outline"
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                  aria-label={t("Move earlier")}
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="icon"
                  variant="outline"
                  disabled={disabled || index === selected.length - 1}
                  onClick={() => move(index, 1)}
                  aria-label={t("Move later")}
                >
                  <ArrowDown />
                </Button>
                {!profiles.some((profile) => Number(profile.id) === id) && (
                  <Button variant="outline" disabled={disabled} onClick={() => select(id, false)}>
                    {t("Remove")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          {(
            [
              ["max_parallel", t("Parallel providers"), 1, 8],
              ["max_calls", t("Maximum model calls"), 1, 64],
              ["timeout_seconds", t("Seconds per model call"), 5, 90],
            ] as const
          ).map(([field, label, min, max]) => (
            <div key={field} className="grid gap-2">
              <Label htmlFor={`team-${field}`}>{label}</Label>
              <Input
                id={`team-${field}`}
                type="number"
                min={min}
                max={max}
                value={config[field]}
                disabled={disabled}
                onChange={(event) => setConfig((previous) => ({ ...previous, [field]: Number(event.target.value) }))}
              />
            </div>
          ))}
        </div>
        <p className="text-muted-foreground text-xs">
          {t(
            "Add any number of saved profiles. Each run uses up to 16 selected profiles with a bounded call budget. A single available model is marked as lacking independent review.",
          )}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={disabled} onClick={() => void save()}>
            {loading || saving ? <Loader2 className="animate-spin" /> : <Save />}
            {t("Save team")}
          </Button>
          <Link href="/function/blueprints" className="text-primary text-sm underline">
            {t("Open Blueprints")}
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
