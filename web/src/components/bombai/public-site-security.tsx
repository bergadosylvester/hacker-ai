"use client";

import { useRef } from "react";

import { Copy, Download } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import type { PublicSiteAnalysis } from "@/lib/public-site-analysis";
import { generateSecurityImprovementPrompt, publicSiteSecurityReview } from "@/lib/public-site-security";

function download(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PublicSiteSecurity({ analysis }: { analysis: PublicSiteAnalysis }) {
  const review = publicSiteSecurityReview(analysis);
  const prompt = generateSecurityImprovementPrompt(analysis);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(t("Security prompt copied."));
    } catch {
      promptRef.current?.focus();
      promptRef.current?.select();
      toast.message(t("Automatic copy is unavailable. Copy the selected prompt manually."));
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>{t("Referenced endpoints")}</CardTitle>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            download(JSON.stringify(review, null, 2), "bombai-endpoint-inventory.json", "application/json")
          }
        >
          <Download className="size-4" />
          {t("Download endpoints JSON")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-muted-foreground text-sm">
          {t(
            "These URLs are referenced by collected HTML. Exposure alone is not a vulnerability; uncollected endpoints were not tested.",
          )}
        </p>
        <p className="text-sm">
          {t("Showing {shown} of {total} referenced URLs.", {
            shown: review.endpoints.length,
            total: review.total_referenced_endpoints,
          })}
        </p>
        <div className="max-h-80 overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("URL")}</TableHead>
                <TableHead>{t("Reference types")}</TableHead>
                <TableHead>{t("Declared form methods")}</TableHead>
                <TableHead>{t("Collection")}</TableHead>
                <TableHead>{t("Source IDs")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {review.endpoints.map((endpoint) => (
                <TableRow key={endpoint.url}>
                  <TableCell className="max-w-sm whitespace-normal break-all font-mono text-xs">
                    {endpoint.url}
                  </TableCell>
                  <TableCell className="whitespace-normal text-xs">
                    {endpoint.kinds.join(", ")}
                    <br />
                    {endpoint.relationship}
                  </TableCell>
                  <TableCell>{endpoint.declared_form_methods.join(", ") || "—"}</TableCell>
                  <TableCell className="whitespace-normal text-xs">
                    {endpoint.retrieval === "collected"
                      ? `HTTP ${endpoint.collected_status}`
                      : endpoint.retrieval === "imported"
                        ? t("Imported")
                        : t("Reference only")}
                  </TableCell>
                  <TableCell className="max-w-40 whitespace-normal text-xs">{endpoint.source_ids.join(", ")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {review.observations.length > 0 && (
          <details className="rounded-lg border p-3" open>
            <summary className="cursor-pointer font-medium text-sm">{t("Security observations")}</summary>
            <ul className="mt-3 space-y-3 text-sm">
              {review.observations.map((observation) => (
                <li key={`${observation.title}-${observation.detail}`} className="space-y-1">
                  <p className="font-medium">{observation.title}</p>
                  <p>{observation.detail}</p>
                  <p className="text-muted-foreground">
                    {observation.recommendation} ({observation.source_ids.join(", ")})
                  </p>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void copy()}>
            <Copy className="size-4" />
            {t("Copy security prompt")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => download(prompt, "bombai-security-improvement-prompt.txt", "text/plain")}
          >
            <Download className="size-4" />
            {t("Download security prompt")}
          </Button>
        </div>
        <Label htmlFor="bombai-security-prompt">{t("Security improvement prompt")}</Label>
        <Textarea
          id="bombai-security-prompt"
          ref={promptRef}
          value={prompt}
          readOnly
          rows={10}
          className="max-h-96 resize-y font-mono text-xs"
        />
      </CardContent>
    </Card>
  );
}
