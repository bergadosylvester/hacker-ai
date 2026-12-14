"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { t } from "@/i18n";
import type { PublicSiteAnalysis } from "@/lib/public-site-analysis";
import { publicSiteArchitectureSVG } from "@/lib/public-site-architecture";

export function PublicSiteArchitecture({ analysis }: { analysis: PublicSiteAnalysis }) {
  const svg = publicSiteArchitectureSVG(analysis);

  function download() {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "bombai-website-architecture.svg";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>{t("Website architecture graphic")}</CardTitle>
        <Button type="button" variant="outline" onClick={download}>
          <Download className="size-4" />
          {t("Download architecture SVG")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-muted-foreground text-sm">
          {t("Collected pages and declared interface structure. Private backend details remain unknown.")}
        </p>
        <div className="overflow-x-auto rounded-xl border bg-white">
          {/* A self-contained SVG image keeps all website text inert. */}
          {/* biome-ignore lint/performance/noImgElement: local generated vector graphic with no image service. */}
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
            alt={t("Website architecture graphic")}
            className="block w-full min-w-[800px]"
          />
        </div>
      </CardContent>
    </Card>
  );
}
