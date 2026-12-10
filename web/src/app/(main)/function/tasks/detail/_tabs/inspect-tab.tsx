"use client";

import * as React from "react";

import { CheckIcon, CopyIcon, Crosshair, Download, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import type { Finding, Task, TaskNode, TrafficExchange } from "@/lib/types";
import { copyText } from "@/lib/utils";

function hostFromDescription(description: string): string {
  const m = description.match(/^Target: (https?:\/\/[^\r\n]+)$/m);
  if (!m) return "";
  try {
    return new URL(m[1]).hostname;
  } catch {
    return "";
  }
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="font-semibold text-2xl">{value}</div>
      <div className="text-muted-foreground text-sm">{label}</div>
    </div>
  );
}

export function InspectTab({ taskId }: { taskId: string }) {
  const [task, setTask] = React.useState<Task | null>(null);
  const [findings, setFindings] = React.useState<Finding[]>([]);
  const [graph, setGraph] = React.useState<TaskNode[]>([]);
  const [exchanges, setExchanges] = React.useState<TrafficExchange[]>([]);
  const [report, setReport] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [copied, setCopied] = React.useState(false);
  const [selectedExchange, setSelectedExchange] = React.useState("");
  const [exchangeDetail, setExchangeDetail] = React.useState<{ req: string; resp: string } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    const [tk, f, g] = await Promise.all([
      api.task(taskId).catch(() => null),
      api.findings(taskId).catch(() => [] as Finding[]),
      api.explorationGraph(taskId).catch(() => ({ nodes: [] as TaskNode[], edges: [] })),
    ]);
    setTask(tk);
    setFindings(f);
    setGraph(g.nodes);
    const host = tk ? hostFromDescription(tk.description) : "";
    const tr = await api
      .traffic(0, 100, host, "", "")
      .catch(() => ({ enabled: false, exchanges: [] as TrafficExchange[] }));
    setExchanges(tr.exchanges ?? []);
    const md = await api.report(taskId).catch(() => "");
    setReport(md);
    setLoading(false);
  }, [taskId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function copy() {
    if (!report) return;
    const ok = await copyText(report);
    if (ok) {
      setCopied(true);
      toast.success(t("Markdown copied"));
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error(t("Copy failed; please select the text and copy it manually"));
    }
  }

  function download() {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([report], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `bombai-${taskId}-inspect.md`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const verified = findings.filter((f) => f.verification_status === "verified").length;
  const withEvidence = findings.filter((f) => (f.traffic_count ?? 0) > 0).length;
  const graphCounts = graph.reduce<Record<string, number>>((acc, node) => {
    acc[node.type] = (acc[node.type] ?? 0) + 1;
    return acc;
  }, {});

  async function openExchange(id: string) {
    setSelectedExchange(id);
    try {
      const detail = await api.trafficExchange(id);
      setExchangeDetail({ req: detail.req, resp: detail.resp });
    } catch {
      setExchangeDetail(null);
    }
  }

  const apis = React.useMemo(() => {
    const map = new Map<string, { method: string; path: string; status: number; count: number }>();
    for (const ex of exchanges) {
      let path = ex.url;
      try {
        path = new URL(ex.url).pathname;
      } catch {
        /* keep raw url when it cannot be parsed */
      }
      const key = `${ex.method} ${path}`;
      const cur = map.get(key);
      if (cur) {
        cur.count += 1;
        cur.status = ex.status;
      } else {
        map.set(key, { method: ex.method, path, status: ex.status, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [exchanges]);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Crosshair className="size-4" /> {t("Inspection feedback")}
          </CardTitle>
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} /> {t("Refresh")}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {task && (
            <p className="text-muted-foreground text-sm">
              {t("Target host")}: {hostFromDescription(task.description) || t("unknown")}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label={t("Exchanges captured")} value={exchanges.length} />
            <Stat label={t("Findings")} value={findings.length} />
            <Stat label={t("Verified")} value={verified} />
            <Stat label={t("With bound traffic")} value={withEvidence} />
          </div>
          <p className="text-muted-foreground text-sm">
            {t("Graph")}:{" "}
            {Object.keys(graphCounts).length
              ? Object.entries(graphCounts)
                  .map(([k, v]) => `${k} ${v}`)
                  .join(" · ")
              : t("No nodes yet.")}
          </p>
          <p className="text-sm">
            {findings.length === 0
              ? t("No findings recorded for this task.")
              : t("{findings} findings · {verified} verified · {withEvidence} with bound traffic evidence.", {
                  findings: findings.length,
                  verified,
                  withEvidence,
                })}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t("Network details")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="max-h-64 overflow-y-auto rounded-lg border">
            {!exchanges.length && <p className="p-3 text-muted-foreground text-sm">{t("No exchanges to inspect.")}</p>}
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
            <p className="text-muted-foreground text-sm">{t("Select an exchange to view its request and response.")}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t("APIs")}</CardTitle>
        </CardHeader>
        <CardContent>
          {!apis.length ? (
            <p className="text-muted-foreground text-sm">{t("No exchanges to inspect.")}</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-muted-foreground text-xs">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">{t("Method")}</th>
                    <th className="px-3 py-2 text-left font-medium">{t("Path")}</th>
                    <th className="px-3 py-2 text-left font-medium">{t("Status")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("Hits")}</th>
                  </tr>
                </thead>
                <tbody>
                  {apis.map((api) => (
                    <tr key={`${api.method} ${api.path}`} className="border-t">
                      <td className="px-3 py-2 font-mono text-xs">{api.method}</td>
                      <td className="px-3 py-2 font-mono text-xs break-all">{api.path}</td>
                      <td className="px-3 py-2 font-mono text-xs">{api.status}</td>
                      <td className="px-3 py-2 text-right">{api.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle className="text-sm">{t("Feedback report")}</CardTitle>
          {report && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={copy}>
                {copied ? <CheckIcon /> : <CopyIcon />} {t("Copy")}
              </Button>
              <Button size="sm" variant="outline" onClick={download}>
                <Download className="size-4" /> {t("Download")}
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="py-8 text-center text-muted-foreground text-sm">{t("Loading…")}</p>
          ) : report ? (
            <div className="max-h-[60vh] overflow-auto rounded-md border bg-muted/20 p-4">
              <Markdown text={report} />
            </div>
          ) : (
            <p className="py-8 text-center text-muted-foreground text-sm">{t("No report yet")}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
