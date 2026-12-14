"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import Link from "next/link";

import { ArrowRight, Crosshair, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { ASSAULT_MARKER } from "@/lib/bombai";
import { setVisibleInterval } from "@/lib/polling";
import type { Finding, FindingTrafficBinding, Task, TaskNode, TrafficExchange } from "@/lib/types";

const ACTIVE = new Set(["running", "queued", "planning"]);

function hostFromDescription(description: string): string {
  const m = description.match(/^Target: (https?:\/\/[^\r\n]+)$/m);
  if (!m) return "";
  try {
    return new URL(m[1]).hostname;
  } catch {
    return "";
  }
}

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

export default function InspectPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [taskId, setTaskId] = useState("");
  const [findings, setFindings] = useState<Finding[]>([]);
  const [graph, setGraph] = useState<TaskNode[]>([]);
  const [exchanges, setExchanges] = useState<TrafficExchange[]>([]);
  const [host, setHost] = useState("");
  const [selectedFinding, setSelectedFinding] = useState("");
  const [bindings, setBindings] = useState<FindingTrafficBinding[]>([]);
  const [bindingDetail, setBindingDetail] = useState<{ request: string; response: string } | null>(null);
  const [selectedExchange, setSelectedExchange] = useState("");
  const [exchangeDetail, setExchangeDetail] = useState<{ req: string; resp: string } | null>(null);
  const [report, setReport] = useState("");
  const [reportLoading, setReportLoading] = useState(false);
  const [running, setRunning] = useState(false);

  const reportController = useRef<AbortController | null>(null);

  // Load attack tasks (BOMBAI_ASSAULT_V1) once.
  useEffect(() => {
    let cancelled = false;
    api
      .tasks()
      .then(({ tasks: items }) => {
        if (cancelled) return;
        const assault = items.filter((task) => task.description.startsWith(`${ASSAULT_MARKER}\n`));
        setTasks(assault);
        if (assault.length) setTaskId((current) => current || assault[0].id);
      })
      .catch(() => {
        /* non-fatal */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!taskId) return;
    const [f, g] = await Promise.all([
      api.findings(taskId).catch(() => [] as Finding[]),
      api.explorationGraph(taskId).catch(() => ({ nodes: [] as TaskNode[], edges: [] })),
    ]);
    setFindings(f);
    setGraph(g.nodes);
    const h = hostFromDescription(tasks.find((task) => task.id === taskId)?.description ?? "");
    setHost(h);
    const tr = await api
      .traffic(0, 100, h, "", "")
      .catch(() => ({ enabled: false, exchanges: [] as TrafficExchange[] }));
    setExchanges(tr.exchanges ?? []);
  }, [taskId, tasks]);

  // Load on task change and poll live while the attack is running.
  useEffect(() => {
    if (!taskId) return;
    setSelectedFinding("");
    setBindings([]);
    setBindingDetail(null);
    setSelectedExchange("");
    setExchangeDetail(null);
    setReport("");
    setRunning(ACTIVE.has(tasks.find((task) => task.id === taskId)?.status ?? ""));
    void refresh();
    const stop = setVisibleInterval(() => void refresh(), 10000);
    return stop;
  }, [taskId, tasks, refresh]);

  async function runAttack() {
    if (!taskId) return;
    try {
      await api.controlTask(taskId, "resume");
      setRunning(true);
      toast.success(t("Attack resumed. The engine is inspecting and attacking the target within the approved scope."));
      void refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Could not resume the attack."));
    }
  }

  async function openExchange(id: string) {
    setSelectedExchange(id);
    try {
      const detail = await api.trafficExchange(id);
      setExchangeDetail({ req: detail.req, resp: detail.resp });
    } catch {
      setExchangeDetail(null);
    }
  }

  async function openFinding(id: string) {
    setSelectedFinding(id);
    setBindingDetail(null);
    try {
      const ft = await api.findingTraffic(id, taskId);
      setBindings(ft.bindings ?? []);
    } catch {
      setBindings([]);
    }
  }

  async function openBinding(bindingId: string) {
    if (!selectedFinding) return;
    try {
      const d = await api.findingTrafficDetail(selectedFinding, bindingId, taskId);
      setBindingDetail({ request: d.request?.content ?? "", response: d.response?.content ?? "" });
    } catch {
      setBindingDetail(null);
    }
  }

  async function generateReport() {
    if (!taskId) return;
    const controller = new AbortController();
    reportController.current = controller;
    setReportLoading(true);
    try {
      const md = await api.report(taskId);
      if (reportController.current === controller) setReport(md);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Could not generate the report."));
    } finally {
      if (reportController.current === controller) setReportLoading(false);
    }
  }

  async function copyReport() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report);
      toast.success(t("Report copied."));
    } catch {
      toast.message(t("Automatic copy is unavailable. Download the report instead."));
    }
  }

  const graphCounts = graph.reduce<Record<string, number>>((acc, node) => {
    acc[node.type] = (acc[node.type] ?? 0) + 1;
    return acc;
  }, {});
  const selectedTask = tasks.find((task) => task.id === taskId);

  if (!tasks.length) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        <header className="rounded-2xl border bg-gradient-to-br from-orange-500/10 via-background to-background p-6 md:p-8">
          <div className="mb-3 flex items-center gap-2 font-medium text-orange-600 text-sm">
            <Crosshair className="size-4" /> {t("Inspect")}
          </div>
          <h1 className="font-semibold text-3xl tracking-tight">{t("Inspect network and attack")}</h1>
          <p className="mt-3 max-w-3xl text-muted-foreground">
            {t(
              "Correlate the recorded HTTP traffic with the agentic attack evidence for an attack task, then send a feedback report.",
            )}
          </p>
        </header>
        <Card>
          <CardContent className="flex min-h-48 flex-col items-center justify-center gap-3 text-center">
            <p className="text-muted-foreground">{t("No attack tasks yet. Start one from Blueprints.")}</p>
            <Button variant="outline" asChild>
              <Link href="/function/blueprints">
                {t("Run an attack task")} <ArrowRight className="size-4" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6">
      <header className="rounded-2xl border bg-gradient-to-br from-orange-500/10 via-background to-background p-6 md:p-8">
        <div className="mb-3 flex items-center gap-2 font-medium text-orange-600 text-sm">
          <Crosshair className="size-4" /> {t("Inspect")}
        </div>
        <h1 className="font-semibold text-3xl tracking-tight">{t("Inspect network and attack")}</h1>
        <p className="mt-3 max-w-3xl text-muted-foreground">
          {t(
            "Correlate the recorded HTTP traffic with the agentic attack evidence for an attack task, then send a feedback report.",
          )}
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="inspect-task">{t("Attack task")}</Label>
          <select
            id="inspect-task"
            className="h-9 min-w-72 rounded-md border bg-background px-3 text-sm"
            value={taskId}
            onChange={(e) => setTaskId(e.target.value)}
          >
            {tasks.map((task) => (
              <option key={task.id} value={task.id}>
                {task.name || `#${task.id}`} · {task.status}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inspect-host">{t("Target host")}</Label>
          <Input id="inspect-host" value={host} readOnly className="w-56 bg-muted" />
        </div>
        <Button variant="outline" onClick={() => void runAttack()}>
          <Crosshair className="size-4" />
          {running ? t("Running") : t("Run / resume attack")}
        </Button>
        <Button onClick={() => void generateReport()} disabled={reportLoading}>
          <Send className="size-4" />
          {reportLoading ? t("Generating…") : t("Generate feedback report")}
        </Button>
        {selectedTask && (
          <Button variant="ghost" asChild>
            <Link href={`/function/tasks/detail?id=${encodeURIComponent(selectedTask.id)}`}>
              {t("Open task")} <ArrowRight className="size-4" />
            </Link>
          </Button>
        )}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        {/* Network pane */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              {t("Network traffic")}
              <Button size="sm" variant="ghost" onClick={() => void refresh()}>
                <RefreshCw className="size-4" />
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="max-h-72 overflow-y-auto rounded-lg border">
              {!exchanges.length && <p className="p-3 text-muted-foreground text-sm">{t("No exchanges captured.")}</p>}
              {exchanges.map((ex) => (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => void openExchange(ex.id)}
                  className={`flex w-full items-center gap-2 border-b px-3 py-2 text-left text-sm last:border-b-0 hover:bg-muted ${
                    selectedExchange === ex.id ? "bg-muted" : ""
                  }`}
                >
                  <span className="w-14 shrink-0 font-mono text-xs opacity-70">{ex.method}</span>
                  <span className="w-12 shrink-0 font-mono text-xs">{ex.status}</span>
                  <span className="min-w-0 flex-1 truncate">{ex.url}</span>
                </button>
              ))}
            </div>
            {exchangeDetail ? (
              <div className="space-y-2">
                <p className="font-medium text-sm">{t("Request")}</p>
                <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap">
                  {exchangeDetail.req}
                </pre>
                <p className="font-medium text-sm">{t("Response")}</p>
                <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap">
                  {exchangeDetail.resp}
                </pre>
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">
                {t("Select an exchange to view its request and response.")}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Attack pane */}
        <Card>
          <CardHeader>
            <CardTitle>{t("Attack evidence")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-muted-foreground text-sm">
              {t("Graph")}:{" "}
              {Object.keys(graphCounts).length
                ? Object.entries(graphCounts)
                    .map(([k, v]) => `${k} ${v}`)
                    .join(" · ")
                : t("No nodes yet.")}
            </p>
            <div className="max-h-60 overflow-y-auto rounded-lg border">
              {!findings.length && (
                <p className="p-3 text-muted-foreground text-sm">{t("No findings for this task.")}</p>
              )}
              {findings.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => void openFinding(f.id)}
                  className={`flex w-full items-center gap-2 border-b px-3 py-2 text-left text-sm last:border-b-0 hover:bg-muted ${
                    selectedFinding === f.id ? "bg-muted" : ""
                  }`}
                >
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs capitalize">{String(f.severity)}</span>
                  <span className="min-w-0 flex-1 truncate">{f.name || f.vulnclass}</span>
                  <span className="text-muted-foreground text-xs">{String(f.status)}</span>
                </button>
              ))}
            </div>
            {selectedFinding ? (
              bindings.length ? (
                <div className="space-y-2">
                  <p className="font-medium text-sm">{t("Bound traffic evidence")}</p>
                  <div className="max-h-52 overflow-y-auto rounded-lg border">
                    {bindings.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => void openBinding(b.id)}
                        className="flex w-full items-center gap-2 border-b px-3 py-2 text-left text-sm last:border-b-0 hover:bg-muted"
                      >
                        <span className="w-14 shrink-0 font-mono text-xs opacity-70">{b.snapshot.method}</span>
                        <span className="w-12 shrink-0 font-mono text-xs">{b.snapshot.status}</span>
                        <span className="min-w-0 flex-1 truncate">{b.snapshot.url}</span>
                        <span className="text-muted-foreground text-xs">{b.role}</span>
                      </button>
                    ))}
                  </div>
                  {bindingDetail && (
                    <div className="space-y-2">
                      <p className="font-medium text-sm">{t("Request")}</p>
                      <pre className="max-h-48 overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap">
                        {bindingDetail.request}
                      </pre>
                      <p className="font-medium text-sm">{t("Response")}</p>
                      <pre className="max-h-48 overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap">
                        {bindingDetail.response}
                      </pre>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">{t("No bound traffic for this finding.")}</p>
              )
            ) : (
              <p className="text-muted-foreground text-sm">
                {t("Select a finding to view its bound traffic evidence.")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {report && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              {t("Feedback report")}
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => void copyReport()}>
                  {t("Copy")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => download(report, `bombai-${taskId}-report.md`, "text/markdown")}
                >
                  {t("Download")}
                </Button>
              </div>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-muted-foreground text-sm">
              {t(
                "Findings auto-notify configured channels (System → Notifications). Copy or download this report to send it.",
              )}
            </p>
            <pre className="max-h-[60vh] overflow-auto rounded-lg bg-muted p-4 text-xs whitespace-pre-wrap">
              {report}
            </pre>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
