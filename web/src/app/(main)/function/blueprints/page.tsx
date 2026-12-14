"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";

import { ArrowRight, Copy, Download, Layers3, RefreshCw, ScanLine, ShieldAlert, Swords, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PublicSiteArchitecture } from "@/components/bombai/public-site-architecture";
import { PublicSiteReconstruction } from "@/components/bombai/public-site-reconstruction";
import { PublicSiteSecurity } from "@/components/bombai/public-site-security";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useQueryState } from "@/hooks/use-query-state";
import { t } from "@/i18n";
import { ApiError, api } from "@/lib/api";
import {
  ASSAULT_MARKER,
  BLUEPRINT_SECTIONS,
  type BlueprintSection,
  BOMBAI_MARKER,
  blueprintDiagram,
  blueprintMarkdown,
  createAssaultTask,
  createBlueprintTask,
  generateSiteRebuildPrompt,
  normalizeTarget,
  reconstructionBrief,
} from "@/lib/bombai";
import { type BlueprintReview, loadBlueprintArtifacts } from "@/lib/bombai-artifacts";
import { MOCK } from "@/lib/mock/enabled";
import { setVisibleInterval } from "@/lib/polling";
import type { PublicSiteAnalysis } from "@/lib/public-site-analysis";
import type { Task } from "@/lib/types";

const SECTION_LABELS: Record<BlueprintSection, string> = {
  pages: "Pages",
  components: "Components",
  workflows: "Workflows",
  api: "API contracts",
  data: "Data model",
  authentication: "Authentication",
  integrations: "Integrations",
  deployment: "Deployment",
};
const AUTH_BASES = [
  { id: "A", label: "Sample A — Client-authorized engagement" },
  { id: "B", label: "Sample B — Bug-bounty / VDP program" },
  { id: "C", label: "Sample C — Asset I own" },
];
const AUTH_ACTIVITIES = [
  { id: "recon", label: "Reconnaissance only" },
  { id: "scan", label: "Recon + vulnerability scanning" },
  { id: "exploit", label: "+ Exploitation (non-destructive proof)" },
  { id: "auth", label: "+ Authenticated / business-logic testing" },
];
const AUTH_WINDOWS = [
  { id: "24h", label: "24 hours" },
  { id: "72h", label: "72 hours" },
  { id: "7d", label: "7 days" },
  { id: "custom", label: "Custom (see details)" },
];
const EMPTY_REVIEW: BlueprintReview = { blueprint: null, artifacts: [], errors: [], pendingRuns: 0 };

function download(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function BlueprintsPage() {
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [generatedPrompt, setGeneratedPrompt] = useState<{ inputs: string; text: string } | null>(null);
  const [analysis, setAnalysis] = useState<PublicSiteAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [useSavedPage, setUseSavedPage] = useState(false);
  const [savedPage, setSavedPage] = useState<File | null>(null);
  const [analysisFailure, setAnalysisFailure] = useState<{
    inputs: string;
    message: string;
    allowSavedPageRecovery: boolean;
    checkpoint?: unknown;
  } | null>(null);
  const analysisController = useRef<AbortController | null>(null);
  const analysisSequence = useRef(0);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const promptInputs = JSON.stringify([
    target,
    name,
    brief,
    useSavedPage,
    savedPage?.name,
    savedPage?.size,
    savedPage?.lastModified,
  ]);
  const currentPrompt = generatedPrompt?.inputs === promptInputs ? generatedPrompt.text : "";
  const currentFailure = analysisFailure?.inputs === promptInputs ? analysisFailure.message : "";
  const allowSavedPageRecovery = !!currentFailure && !!analysisFailure?.allowSavedPageRecovery;
  const [authorized, setAuthorized] = useState(false);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  // Active attack task: a separate, explicit confirmation and a guard against a
  // double click, because this launches the offensive engine rather than a passive
  // collection. The created task id is surfaced so the operator can open it.
  const [attackAuthorized, setAttackAuthorized] = useState(false);
  // Authorization basis the operator declares for an active attack task (recorded into the task).
  const [authBasis, setAuthBasis] = useState("");
  const [authDetail, setAuthDetail] = useState("");
  const [authActivities, setAuthActivities] = useState("scan");
  const [authWindow, setAuthWindow] = useState("72h");
  const [creatingAttack, setCreatingAttack] = useState(false);
  const creatingAttackRef = useRef(false);
  const [attackTasks, setAttackTasks] = useState<Task[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<Task | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [deleteError, setDeleteError] = useState("");
  const [taskId, setTaskId] = useQueryState("task", "");
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [review, setReview] = useState<BlueprintReview>(EMPTY_REVIEW);
  const [reviewTaskId, setReviewTaskId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [taskStatus, setTaskStatus] = useState("");
  const [section, setSection] = useState<BlueprintSection>("pages");
  const [reviewed, setReviewed] = useState(false);
  const selectedTask = tasks.find((task) => task.id === taskId);
  const selectedTarget = selectedTask?.description.match(/^Target: (https?:\/\/[^\r\n]+)$/m)?.[1] ?? "";

  // The assistant can run a blueprint and hand off its target URL; pick it up once
  // and pre-fill the field so the collected target is ready to review here.
  useEffect(() => {
    try {
      const pending = sessionStorage.getItem("bombai:pending-url");
      if (pending) {
        sessionStorage.removeItem("bombai:pending-url");
        setTarget((current) => current || pending);
      }
    } catch {
      /* sessionStorage may be unavailable */
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    setListError("");
    api
      .tasks()
      .then(({ tasks: items }) => {
        if (cancelled) return;
        setTasks(items.filter((task) => task.description.startsWith(`${BOMBAI_MARKER}\n`)));
        setAttackTasks(items.filter((task) => task.description.startsWith(`${ASSAULT_MARKER}\n`)));
      })
      .catch((err: unknown) => {
        if (!cancelled) setListError(err instanceof Error ? err.message : t("Could not load tasks."));
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly reloads the same task's artifacts on operator request.
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let terminal = false;
    setReview(EMPTY_REVIEW);
    setReviewTaskId("");
    setReviewed(false);
    setError("");
    setTaskStatus("");
    if (!selectedTask || !selectedTarget) {
      setLoading(false);
      return;
    }
    const id = selectedTask.id;
    async function load() {
      if (inFlight || cancelled) return;
      inFlight = true;
      setLoading(true);
      // A refresh invalidates the operator's prior review and all export buttons
      // until the new task snapshot has been validated.
      setReviewed(false);
      try {
        const task = await api.task(id);
        const next = await loadBlueprintArtifacts(api, id, selectedTarget);
        if (cancelled) return;
        terminal = ["done", "failed", "timeout"].includes(task.status);
        if (next.blueprint)
          next.blueprint.collection_status = { task_status: task.status, pending_runs: next.pendingRuns };
        setTaskStatus(task.status);
        setReview(next);
        setReviewTaskId(id);
        setError("");
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t("Could not load blueprint."));
          setReview(EMPTY_REVIEW);
        }
      } finally {
        inFlight = false;
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    const stopPolling = setVisibleInterval(async () => {
      if (!terminal) await load();
    }, 15000);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [selectedTask, selectedTarget, refresh]);

  useEffect(() => {
    return () => {
      analysisController.current?.abort();
      analysisSequence.current++;
    };
  }, []);

  async function generatePrompt(e: React.FormEvent) {
    e.preventDefault();
    if (analyzing) return;
    const sequence = ++analysisSequence.current;
    const controller = new AbortController();
    analysisController.current = controller;
    setAnalyzing(true);
    setGeneratedPrompt(null);
    setAnalysis(null);
    setAnalysisFailure(null);
    try {
      const normalized = normalizeTarget(target);
      let sourceHtml: string | undefined;
      if (useSavedPage) {
        if (!savedPage || savedPage.size > 2_000_000 || !savedPage.size)
          throw new Error(t("Choose a nonempty HTML file no larger than 2 MB."));
        sourceHtml = await savedPage.text();
        if (sequence !== analysisSequence.current || controller.signal.aborted) return;
      }
      const collected = await api.analyzePublicSite(normalized, controller.signal, sourceHtml, { name, brief });
      if (!collected.reconstruction)
        throw new Error(t("WhiteRabbitNeo reconstruction is missing. Restart BombAI to load the updated analyzer."));
      const text = generateSiteRebuildPrompt(normalized, name, brief, collected);
      if (sequence !== analysisSequence.current) return;
      setAnalysis(collected);
      setGeneratedPrompt({ inputs: promptInputs, text });
    } catch (err) {
      if (sequence !== analysisSequence.current || controller.signal.aborted) return;
      setGeneratedPrompt(null);
      const message = err instanceof Error ? err.message : t("Could not generate prompt.");
      setAnalysisFailure({
        inputs: promptInputs,
        message,
        allowSavedPageRecovery: !(err instanceof ApiError && err.status === 503),
        checkpoint: err instanceof ApiError ? err.checkpoint : undefined,
      });
      toast.error(message);
    } finally {
      if (sequence === analysisSequence.current) setAnalyzing(false);
    }
  }

  async function copyPrompt() {
    if (!currentPrompt) return;
    try {
      await navigator.clipboard.writeText(currentPrompt);
      toast.success(t("Prompt copied."));
    } catch {
      promptRef.current?.focus();
      promptRef.current?.select();
      toast.message(t("Automatic copy is unavailable. Copy the selected prompt manually."));
    }
  }

  async function create() {
    if (!authorized || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    try {
      const task = await api.createTask(createBlueprintTask(target, name, brief));
      setTasks((items) => [task, ...items.filter((item) => item.id !== task.id)]);
      setTaskId(task.id);
      setAuthorized(false);
      toast.success(t("Blueprint task started."));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Could not create task."));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function createAttack() {
    if (!attackAuthorized || !authBasis || creatingAttackRef.current) return;
    creatingAttackRef.current = true;
    setCreatingAttack(true);
    try {
      const basisLabel = AUTH_BASES.find((b) => b.id === authBasis)?.label ?? authBasis;
      const activityLabel = AUTH_ACTIVITIES.find((a) => a.id === authActivities)?.label;
      const windowLabel = AUTH_WINDOWS.find((w) => w.id === authWindow)?.label;
      const detailParts = [activityLabel && t(activityLabel), windowLabel && t(windowLabel), authDetail.trim()].filter(
        (part): part is string => Boolean(part),
      );
      const task = await api.createTask(
        createAssaultTask(target, name, brief, {
          basis: t(basisLabel),
          detail: detailParts.join(" · ") || undefined,
        }),
      );
      setAttackTasks((items) => [task, ...items.filter((item) => item.id !== task.id)]);
      setAttackAuthorized(false);
      setAuthBasis("");
      setAuthDetail("");
      setAuthActivities("scan");
      setAuthWindow("72h");
      toast.success(t("Attack task started."));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Could not create attack task."));
    } finally {
      creatingAttackRef.current = false;
      setCreatingAttack(false);
    }
  }

  async function deleteBombaiTask() {
    if (!deleteTarget || deletingRef.current) return;
    const id = deleteTarget.id;
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError("");
    try {
      const result = await api.deleteTask(id, {
        delete_assets: false,
        delete_traffic: false,
        delete_files: deleteFiles,
        delete_findings: false,
        delete_llm_records: false,
      });
      setTasks((items) => items.filter((item) => item.id !== id));
      setAttackTasks((items) => items.filter((item) => item.id !== id));
      // Read the current URL selection when deletion finishes, so a newer
      // selection is preserved if navigation occurred while the request ran.
      setTaskId((current) => (current === id ? "" : current));
      setDeleteTarget(null);
      if (result.cleanup_warning) {
        toast.warning(
          t("{summary}; some external data cleanup did not finish: {warning}", {
            summary: t("Task deleted"),
            warning: result.cleanup_warning,
          }),
        );
      } else {
        toast.success(t("Task deleted"));
      }
    } catch (err) {
      setDeleteError(t("Delete failed: {error}", { error: err instanceof Error ? err.message : t("Unknown error") }));
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  // Do not render a previous task's data during a URL/selection transition.
  const blueprint = reviewTaskId === taskId ? review.blueprint : null;
  const claims = blueprint ? BLUEPRINT_SECTIONS.flatMap((key) => blueprint.sections[key]) : [];
  const canExport = !!blueprint && reviewed && !loading && !error;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <header className="rounded-2xl border bg-gradient-to-br from-orange-500/10 via-background to-background p-6 md:p-8">
        {MOCK && (
          <p role="status" className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            {t("Public-page analysis is live. The separate ARTEX observation tasks still use demo data.")}
          </p>
        )}
        <div className="mb-3 flex items-center gap-2 font-medium text-orange-600 text-sm">
          <ScanLine className="size-4" /> BombAI
        </div>
        <h1 className="font-semibold text-3xl tracking-tight">{t("From website to blueprint")}</h1>
        <p className="mt-3 max-w-3xl text-muted-foreground">
          {t(
            "Enter a website URL to collect its public page structure and declared styles, then generate a rebuild prompt containing those details.",
          )}
        </p>
        <p className="mt-3 text-muted-foreground text-sm">
          {t(
            "The prompt includes collected details and explicit gaps. Private backend architecture and JavaScript-only behavior cannot be recovered by this public HTML/CSS collector.",
          )}
        </p>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("Create a website prompt")}</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void generatePrompt(e)} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="bombai-target">{t("Website URL")}</Label>
                  <Input
                    id="bombai-target"
                    type="url"
                    required
                    maxLength={4096}
                    placeholder="https://example.com"
                    value={target}
                    disabled={analyzing}
                    onChange={(e) => setTarget(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="bombai-name">{t("Project name")}</Label>
                  <Input
                    id="bombai-name"
                    maxLength={120}
                    value={name}
                    disabled={analyzing}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="bombai-brief">{t("Rebuild requirements")}</Label>
                  <Textarea
                    id="bombai-brief"
                    maxLength={8000}
                    rows={4}
                    value={brief}
                    disabled={analyzing}
                    onChange={(e) => setBrief(e.target.value)}
                    placeholder={t(
                      "Describe the pages, design, features and workflows to recreate. Do not include credentials.",
                    )}
                  />
                </div>
                {currentFailure && (
                  <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 p-3 text-sm">
                    <p className="break-words text-destructive">{currentFailure}</p>
                    {analysisFailure?.checkpoint != null && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() =>
                          download(
                            JSON.stringify(analysisFailure.checkpoint, null, 2),
                            "bombai-collaboration-checkpoint.json",
                            "application/json",
                          )
                        }
                      >
                        {t("Download completed work and handoff history")}
                      </Button>
                    )}
                    {allowSavedPageRecovery && (
                      <p>
                        {t(
                          "If this public page opens in your browser, save it as HTML and import it below to continue.",
                        )}
                      </p>
                    )}
                  </div>
                )}
                <details open={useSavedPage || allowSavedPageRecovery} className="rounded-lg border p-3">
                  <summary className="cursor-pointer font-medium text-sm">{t("Use a saved public page")}</summary>
                  <div className="mt-3 space-y-3">
                    <p className="text-muted-foreground text-sm">
                      {t(
                        "Open the public page in your browser, press Ctrl+S and save it as HTML. Upload only the page file; linked files and scripts will not be opened or executed. Remove personal information before importing.",
                      )}
                    </p>
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={useSavedPage}
                        disabled={analyzing}
                        onChange={(e) => setUseSavedPage(e.target.checked)}
                      />
                      <span>{t("Import saved HTML instead of requesting the website")}</span>
                    </label>
                    <Label htmlFor="bombai-saved-page">{t("Saved HTML file (maximum 2 MB)")}</Label>
                    <Input
                      id="bombai-saved-page"
                      type="file"
                      accept=".html,.htm,text/html,application/xhtml+xml"
                      disabled={analyzing}
                      onChange={(e) => {
                        setSavedPage(e.target.files?.[0] ?? null);
                        setGeneratedPrompt(null);
                        setAnalysisFailure(null);
                      }}
                    />
                  </div>
                </details>
                <p className="text-muted-foreground text-sm">
                  {t(
                    useSavedPage
                      ? "Saved-page mode parses only the supplied HTML and inline CSS. It makes no website requests and labels the source as operator-provided."
                      : "This makes bounded public GET requests to up to four pages and four same-origin stylesheets. It does not submit forms, execute website scripts or access private networks.",
                  )}
                </p>
                <Button
                  className="w-full"
                  type="submit"
                  disabled={!target.trim() || analyzing || (useSavedPage && !savedPage)}
                >
                  {analyzing
                    ? t("Collecting website details…")
                    : useSavedPage
                      ? t("Import page and generate prompt")
                      : t("Analyze website and generate prompt")}
                  <ArrowRight className="size-4" />
                </Button>
                <details className="rounded-lg border p-3">
                  <summary className="cursor-pointer font-medium text-sm">{t("Run an observation task")}</summary>
                  <div className="mt-4 space-y-4">
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={authorized}
                        onChange={(e) => setAuthorized(e.target.checked)}
                      />
                      <span>{t("I own this website or have permission to assess and document it.")}</span>
                    </label>
                    <p className="text-muted-foreground text-xs">
                      {t(
                        "The selected hostname is scoped explicitly. Additional hosts require approval. Your configured model, sandbox and execution rules apply.",
                      )}
                    </p>
                    <Button
                      className="w-full"
                      disabled={!authorized || creating}
                      type="button"
                      onClick={() => void create()}
                    >
                      {creating ? t("Starting…") : t("Start observation")}
                      <ArrowRight className="size-4" />
                    </Button>
                  </div>
                </details>
                <details className="rounded-lg border border-orange-500/30 p-3">
                  <summary className="flex cursor-pointer items-center gap-2 font-medium text-orange-600 text-sm">
                    <Swords className="size-4" /> {t("Run an attack task")}
                  </summary>
                  <div className="mt-4 space-y-4">
                    <p className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive text-sm">
                      <ShieldAlert className="size-4 shrink-0" />
                      <span>
                        {t(
                          "This starts the active engine against the target: real scanning and exploitation within the approved scope. Destructive or out-of-scope steps still pause for your approval.",
                        )}
                      </span>
                    </p>
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={attackAuthorized}
                        onChange={(e) => setAttackAuthorized(e.target.checked)}
                      />
                      <span>
                        {t("I confirm I am authorized to run active scanning and exploitation against this target.")}
                      </span>
                    </label>
                    <fieldset className="space-y-2">
                      <legend className="font-medium text-sm">{t("Authorization basis")}</legend>
                      {AUTH_BASES.map((b) => (
                        <label key={b.id} className="flex items-start gap-2 text-sm">
                          <input
                            type="radio"
                            name="bombai-auth-basis"
                            className="mt-1"
                            checked={authBasis === b.id}
                            onChange={() => setAuthBasis(b.id)}
                          />
                          <span>{t(b.label)}</span>
                        </label>
                      ))}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label htmlFor="bombai-auth-activities">{t("Allowed activities")}</Label>
                          <select
                            id="bombai-auth-activities"
                            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                            value={authActivities}
                            onChange={(e) => setAuthActivities(e.target.value)}
                          >
                            {AUTH_ACTIVITIES.map((a) => (
                              <option key={a.id} value={a.id}>
                                {t(a.label)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="bombai-auth-window">{t("Test window")}</Label>
                          <select
                            id="bombai-auth-window"
                            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                            value={authWindow}
                            onChange={(e) => setAuthWindow(e.target.value)}
                          >
                            {AUTH_WINDOWS.map((w) => (
                              <option key={w.id} value={w.id}>
                                {t(w.label)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <Input
                        value={authDetail}
                        onChange={(e) => setAuthDetail(e.target.value)}
                        maxLength={400}
                        placeholder={t("Optional: client / program, exact window, security contact")}
                        disabled={!authBasis}
                      />
                    </fieldset>
                    <p className="text-muted-foreground text-xs">
                      {t(
                        "The selected hostname is scoped explicitly. Additional hosts require approval. Your configured model, sandbox and execution rules apply.",
                      )}
                    </p>
                    <Button
                      className="w-full"
                      disabled={!attackAuthorized || !authBasis || creatingAttack}
                      type="button"
                      onClick={() => void createAttack()}
                    >
                      {creatingAttack ? t("Starting…") : t("Start attack")}
                      <ArrowRight className="size-4" />
                    </Button>
                  </div>
                </details>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("Blueprint tasks")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {listLoading && <p className="text-muted-foreground text-sm">{t("Loading…")}</p>}
              {listError && (
                <p role="alert" className="text-destructive text-sm">
                  {listError}
                </p>
              )}
              {!listLoading && !listError && !tasks.length && (
                <p className="text-muted-foreground text-sm">{t("No blueprint tasks yet.")}</p>
              )}
              {tasks.map((task) => (
                <div
                  key={task.id}
                  className={`flex items-center gap-1 rounded-lg border ${task.id === taskId ? "border-orange-500 bg-orange-500/5" : "border-transparent"}`}
                >
                  <button
                    type="button"
                    aria-pressed={task.id === taskId}
                    onClick={() => setTaskId(task.id)}
                    className="min-w-0 flex-1 rounded-lg p-3 text-left text-sm transition-colors hover:bg-muted"
                  >
                    <span className="block break-words font-medium">{task.name}</span>
                    <span className="text-muted-foreground">
                      #{task.id} · {task.id === taskId && taskStatus ? taskStatus : task.status}
                    </span>
                  </button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="mr-1 shrink-0 text-destructive"
                    aria-label={t("Delete task #{id}?", { id: task.id })}
                    title={t("Delete task")}
                    disabled={deleting}
                    onClick={() => {
                      setDeleteFiles(false);
                      setDeleteError("");
                      setDeleteTarget(task);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("Attack tasks")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {listLoading && <p className="text-muted-foreground text-sm">{t("Loading…")}</p>}
              {!listLoading && !attackTasks.length && (
                <p className="text-muted-foreground text-sm">{t("No attack tasks yet.")}</p>
              )}
              {attackTasks.map((task) => (
                <div key={task.id} className="flex items-center gap-2 rounded-lg border p-3">
                  <div className="min-w-0 flex-1">
                    <span className="block break-words font-medium text-sm">{task.name}</span>
                    <span className="text-muted-foreground text-sm">
                      #{task.id} · {task.status}
                    </span>
                  </div>
                  <Button variant="outline" size="sm" asChild>
                    <Link href={`/function/tasks/detail?id=${encodeURIComponent(task.id)}`}>{t("Open task")}</Link>
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="shrink-0 text-destructive"
                    aria-label={t("Delete task #{id}?", { id: task.id })}
                    title={t("Delete task")}
                    disabled={deleting}
                    onClick={() => {
                      setDeleteFiles(false);
                      setDeleteError("");
                      setDeleteTarget(task);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-5" aria-busy={loading}>
          {analyzing && (
            <Card>
              <CardContent className="space-y-2 py-8" role="status">
                <RefreshCw className="size-5 animate-spin" />
                <p>
                  {t(
                    "Collecting public pages and styles, then asking WhiteRabbitNeo to prepare the reconstruction plan. This may take a few minutes.",
                  )}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    analysisSequence.current++;
                    analysisController.current?.abort();
                    setAnalyzing(false);
                  }}
                >
                  {t("Cancel")}
                </Button>
              </CardContent>
            </Card>
          )}
          {currentPrompt && analysis?.reconstruction && (
            <PublicSiteReconstruction reconstruction={analysis.reconstruction} />
          )}
          {currentPrompt && analysis && <PublicSiteArchitecture analysis={analysis} />}
          {currentPrompt && (
            <Card>
              <CardHeader>
                <CardTitle>{t("Architecture and rebuild prompt")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-muted-foreground text-sm">
                  {t(
                    "This prompt contains the collected website snapshot. Review its source references and gaps, then copy it into your coding agent to build the reconstruction.",
                  )}
                </p>
                {analysis && (
                  <p className="text-muted-foreground text-sm">
                    {analysis.collection_mode === "provided-html-css" && (
                      <>
                        <strong>{t("Imported HTML; website response not verified")}</strong>
                        <br />
                      </>
                    )}
                    {analysis.pages.length} {t("pages collected")} · {analysis.evidence.length} {t("source records")} ·{" "}
                    {analysis.gaps.length} {t("collection gaps")}
                    <br />
                    {analysis.canonical_url}
                  </p>
                )}
                {analysis && (
                  <details className="rounded-lg border p-3 text-sm">
                    <summary className="cursor-pointer font-medium">{t("Collected sources and limitations")}</summary>
                    <ul className="mt-3 list-inside list-disc space-y-2">
                      {analysis.pages.map((page) => (
                        <li key={page.evidence_id} className="break-all">
                          {page.title || page.route} — {page.url}
                        </li>
                      ))}
                    </ul>
                    <ul className="mt-3 list-inside list-disc space-y-2 text-muted-foreground">
                      {analysis.gaps.map((gap) => (
                        <li key={gap}>{gap}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" onClick={() => void copyPrompt()}>
                    <Copy className="size-4" />
                    {t("Copy prompt")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => download(currentPrompt, "bombai-site-rebuild-prompt.txt", "text/plain")}
                  >
                    <Download className="size-4" />
                    {t("Download prompt")}
                  </Button>
                  {analysis && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        download(JSON.stringify(analysis, null, 2), "bombai-collected-details.json", "application/json")
                      }
                    >
                      {t("Download collected details")}
                    </Button>
                  )}
                </div>
                <Label htmlFor="bombai-generated-prompt">{t("Generated prompt")}</Label>
                <Textarea
                  id="bombai-generated-prompt"
                  ref={promptRef}
                  readOnly
                  value={currentPrompt}
                  rows={24}
                  className="max-h-[70vh] resize-y font-mono text-xs"
                />
              </CardContent>
            </Card>
          )}
          {currentPrompt && analysis && <PublicSiteSecurity analysis={analysis} />}
          {!taskId && !currentPrompt && (
            <Card>
              <CardContent className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
                <Layers3 className="size-9 text-orange-500" />
                <h2 className="font-semibold text-xl">{t("An architecture you can inspect")}</h2>
                <p className="max-w-md text-muted-foreground">
                  {t(
                    "Enter a website URL and select Generate prompt. Observation tasks are available separately for collecting evidence.",
                  )}
                </p>
              </CardContent>
            </Card>
          )}
          {taskId && !listLoading && !selectedTask && <p role="alert">{t("Blueprint task not found.")}</p>}
          {selectedTask && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-xl">{selectedTask.name}</h2>
                  <p className="break-all text-muted-foreground text-sm">{selectedTarget}</p>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" disabled={loading} onClick={() => setRefresh((n) => n + 1)}>
                    <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
                    {t("Refresh")}
                  </Button>
                  <Button variant="outline" asChild>
                    <Link href={`/function/tasks/detail?id=${encodeURIComponent(taskId)}`}>{t("Open task")}</Link>
                  </Button>
                </div>
              </div>
              {error && (
                <p role="alert" className="rounded-lg border border-destructive/30 p-4 text-destructive">
                  {error}
                </p>
              )}
              {review.errors.length > 0 && reviewTaskId === taskId && (
                <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-sm">
                  <p className="mb-2 font-medium">
                    {t("Artifact validation failed. Exports are blocked until every existing artifact is valid.")}
                  </p>
                  <ul className="list-inside list-disc break-all">
                    {review.errors.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                </div>
              )}
              {!blueprint && !error && !review.errors.length && (
                <Card>
                  <CardContent className="space-y-3 py-8">
                    <h3 className="font-medium">
                      {loading ? t("Reading task artifacts…") : t("Waiting for worker artifacts")}
                    </h3>
                    <p className="text-muted-foreground text-sm">
                      {t(
                        "Workers write bombai-blueprint.json in their run directories. This screen refreshes while the task is active. Open the task to inspect progress, answer questions or resolve approvals.",
                      )}
                    </p>
                    {["done", "failed", "timeout"].includes(taskStatus) && (
                      <p className="text-sm">
                        {t(
                          "The task has ended. If no artifact was written, inspect its trace and rerun the observation work.",
                        )}
                      </p>
                    )}
                  </CardContent>
                </Card>
              )}
              {blueprint && (
                <>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    {["observed", "inferred", "unknown"].map((confidence) => (
                      <Card key={confidence}>
                        <CardContent className="pt-4">
                          <div className="font-semibold text-2xl">
                            {claims.filter((c) => c.confidence === confidence).length}
                          </div>
                          <div className="text-muted-foreground text-sm">{t(confidence)}</div>
                        </CardContent>
                      </Card>
                    ))}
                    <Card>
                      <CardContent className="pt-4">
                        <div className="font-semibold text-2xl">{review.artifacts.length}</div>
                        <div className="text-muted-foreground text-sm">{t("Artifacts")}</div>
                      </CardContent>
                    </Card>
                  </div>
                  <Card>
                    <CardContent className="space-y-4 pt-6">
                      <p className="whitespace-pre-wrap">{blueprint.summary}</p>
                      <p className="text-muted-foreground text-sm">
                        {t(
                          "Evidence references are reported by agents and have not been independently verified. Review them before handing this specification to a builder.",
                        )}
                      </p>
                      <p className="text-muted-foreground text-sm">
                        {t(
                          "Empty sections and unfinished runs are gaps, not evidence that a capability does not exist.",
                        )}{" "}
                        {review.pendingRuns > 0 && `${review.pendingRuns} ${t("runs without artifacts")}`}
                      </p>
                      <label className="flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={reviewed}
                          disabled={loading}
                          onChange={(e) => setReviewed(e.target.checked)}
                        />
                        <span>{t("I have reviewed the evidence references, hypotheses and open questions.")}</span>
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={!canExport}
                          onClick={() =>
                            download(JSON.stringify(blueprint, null, 2), `bombai-${taskId}.json`, "application/json")
                          }
                        >
                          <Download className="size-4" />
                          JSON
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!canExport}
                          onClick={() => download(blueprintMarkdown(blueprint), `bombai-${taskId}.md`, "text/markdown")}
                        >
                          Markdown
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!canExport}
                          onClick={() => download(blueprintDiagram(blueprint), `bombai-${taskId}.mmd`, "text/plain")}
                        >
                          Mermaid
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!canExport}
                          onClick={() =>
                            download(
                              reconstructionBrief(blueprint),
                              `bombai-${taskId}-implementation.md`,
                              "text/markdown",
                            )
                          }
                        >
                          {t("Implementation brief")}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                  <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("Blueprint sections")}>
                    {BLUEPRINT_SECTIONS.map((key) => (
                      <Button
                        key={key}
                        role="tab"
                        aria-selected={section === key}
                        aria-controls={`bombai-panel-${key}`}
                        id={`bombai-tab-${key}`}
                        variant={section === key ? "default" : "outline"}
                        onClick={() => setSection(key)}
                      >
                        {t(SECTION_LABELS[key])}{" "}
                        <span className="text-xs opacity-70">{blueprint.sections[key].length}</span>
                      </Button>
                    ))}
                  </div>
                  <div
                    role="tabpanel"
                    id={`bombai-panel-${section}`}
                    aria-labelledby={`bombai-tab-${section}`}
                    className="space-y-3"
                  >
                    {!blueprint.sections[section].length && (
                      <p className="rounded-lg border border-dashed p-5 text-muted-foreground">
                        {t("Not documented. Further observation or operator input is needed.")}
                      </p>
                    )}
                    {blueprint.sections[section].map((claim) => (
                      <Card key={claim.id}>
                        <CardContent className="space-y-3 pt-5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="font-medium">{claim.title}</h3>
                            <span
                              className={`rounded-full px-2 py-1 text-xs ${claim.confidence === "observed" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : claim.confidence === "inferred" ? "bg-amber-500/10 text-amber-700 dark:text-amber-400" : "bg-muted text-muted-foreground"}`}
                            >
                              {t(claim.confidence)}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap break-words text-sm">{claim.specification}</p>
                          <p className="text-muted-foreground text-sm">
                            <strong>{t("Validation")}: </strong>
                            {claim.validation}
                          </p>
                          {claim.evidence_ids.length > 0 && (
                            <ul className="space-y-2 border-t pt-3 text-xs">
                              {claim.evidence_ids.map((id) => {
                                const evidence = blueprint.evidence.find((item) => item.id === id);
                                return (
                                  <li key={id} className="break-all">
                                    <span className="font-mono">{id}</span> · {evidence?.kind} · {evidence?.reference}
                                    <p className="mt-1 text-muted-foreground">{evidence?.description}</p>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                  <Card>
                    <CardHeader>
                      <CardTitle>{t("Open questions")}</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ul className="list-inside list-disc space-y-2 text-sm">
                        {blueprint.open_questions.map((question, i) => (
                          <li key={`${i}-${question}`}>{question}</li>
                        ))}
                      </ul>
                      {!blueprint.open_questions.length && (
                        <p className="text-muted-foreground text-sm">
                          {t("No open questions were reported; review missing sections before implementation.")}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle>{t("Reconstruction plan")}</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ol className="list-inside list-decimal space-y-2 text-sm">
                        {blueprint.reconstruction_steps.map((step, i) => (
                          <li key={`${i}-${step}`}>{step}</li>
                        ))}
                      </ol>
                    </CardContent>
                  </Card>
                </>
              )}
            </>
          )}
        </div>
      </div>
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deletingRef.current) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete task #{id}?", { id: deleteTarget?.id ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {deleteTarget?.name}{" "}
              {t("This task will be permanently deleted together with its execution records and exploration graph.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={deleteFiles}
              disabled={deleting}
              onChange={(e) => setDeleteFiles(e.target.checked)}
            />
            <span>
              {t("Delete uploaded files, command output, and other artifacts in the task's working directory.")}
            </span>
          </label>
          <p className="text-muted-foreground text-sm">
            {t("Related assets, traffic, findings and LLM records will be preserved.")}
          </p>
          {deleteError && (
            <p role="alert" className="break-words text-destructive text-sm">
              {deleteError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void deleteBombaiTask();
              }}
            >
              {deleting ? t("Deleting") : t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
