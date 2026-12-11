import { assertTeamMetadata } from "./llm-team-contract.mjs";
import { assertReconstructionPlan } from "./reconstruction-contract.mjs";

export interface SiteReconstruction {
  model: string;
  generated_at: string;
  input_sha256: string;
  input_scope: "bounded-public-snapshot";
  collaboration?: {
    schema_version: "bombai.collaboration/v1";
    requested_profiles: { id: number; name: string; model: string }[];
    participants: { id: number; name: string; model: string }[];
    independent_review: boolean;
    degraded: boolean;
    review_issues: string[];
    calls: number;
    events: { sequence: number; stage: string; profile_id: number; profile_name: string; status: string }[];
  };
  plan: {
    summary: string;
    pages: { route: string; purpose: string; components: string[]; evidence_ids: string[] }[];
    design_notes: { recommendation: string; evidence_ids: string[] }[];
    proposed_backend: string;
    implementation_steps: string[];
    unknowns: string[];
  };
}

export interface PublicPage {
  evidence_id: string;
  url: string;
  route: string;
  title: string;
  language: string;
  headings: { level: number; text: string; selector: string }[];
  navigation: { label: string; url: string; same_origin: boolean; query_removed: boolean }[];
  buttons: { label: string; type: string }[];
  forms: {
    method: string;
    action: string | null;
    fields: { tag: string; type: string; name: string; required: boolean }[];
  }[];
  images: { alt: string; url: string | null; width: string; height: string }[];
  landmarks: { tag: string; selector: string; parent: string; child_tags: string[] }[];
  components: { tag: string; count: number }[];
  stylesheets: string[];
  script_urls: string[];
  technology_signals: { name: string; confidence: "observed" | "inferred"; basis: string }[];
}
export interface PublicSiteAnalysis {
  schema_version: "bombai.public-site/v1";
  requested_url: string;
  canonical_url: string;
  captured_at: string;
  collection_mode: "public-html-css" | "provided-html-css";
  pages: PublicPage[];
  styles: {
    reference: string;
    variables: { name: string; value: string }[];
    rules: { selector: string; media: string; declarations: Record<string, string> }[];
    media_queries: string[];
    font_faces: Record<string, string>[];
    truncated: boolean;
  }[];
  evidence: {
    id: string;
    url: string;
    status: number | null;
    content_type: string;
    sha256: string;
    acquisition?: "operator-provided";
  }[];
  gaps: string[];
  skipped_routes: string[];
  reconstruction?: SiteReconstruction;
}

export function assertPublicAnalysis(value: unknown, target: string): asserts value is PublicSiteAnalysis {
  if (!value || typeof value !== "object") throw new Error("The analyzer did not return a website snapshot.");
  const report = value as Partial<PublicSiteAnalysis>;
  if (
    report.schema_version !== "bombai.public-site/v1" ||
    !["public-html-css", "provided-html-css"].includes(report.collection_mode ?? "") ||
    report.requested_url !== new URL(target).href ||
    !report.canonical_url ||
    !report.captured_at ||
    !Number.isFinite(Date.parse(report.captured_at))
  )
    throw new Error("The collected snapshot does not match this website.");
  if (
    !Array.isArray(report.pages) ||
    !report.pages.length ||
    report.pages.length > 4 ||
    !Array.isArray(report.evidence) ||
    !Array.isArray(report.styles) ||
    report.styles.length > 12 ||
    !Array.isArray(report.gaps) ||
    !Array.isArray(report.skipped_routes)
  )
    throw new Error("The analyzer returned incomplete website details.");
  for (const evidence of report.evidence) {
    if (report.collection_mode === "provided-html-css") {
      if (evidence.acquisition !== "operator-provided" || evidence.status !== null)
        throw new Error("Imported source must be labeled operator-provided with unknown HTTP status.");
    } else if (
      evidence.acquisition ||
      !Number.isInteger(evidence.status) ||
      (evidence.status ?? 0) < 200 ||
      (evidence.status ?? 0) >= 300
    ) {
      throw new Error("Live source must have a successful observed HTTP status.");
    }
  }
  const canonical = new URL(report.canonical_url);
  const requested = new URL(target);
  if (
    canonical.hostname.replace(/^www\./, "") !== requested.hostname.replace(/^www\./, "") ||
    !["http:", "https:"].includes(canonical.protocol) ||
    canonical.username ||
    canonical.password
  )
    throw new Error("Unexpected canonical website in the collected snapshot.");
  for (const page of report.pages) {
    if (
      !page ||
      typeof page.title !== "string" ||
      typeof page.route !== "string" ||
      new URL(page.url).origin !== canonical.origin ||
      !Array.isArray(page.headings) ||
      !Array.isArray(page.navigation) ||
      !Array.isArray(page.landmarks) ||
      !Array.isArray(page.forms) ||
      !Array.isArray(page.components) ||
      !Array.isArray(page.buttons) ||
      !Array.isArray(page.images) ||
      !Array.isArray(page.technology_signals)
    )
      throw new Error("The analyzer returned an invalid page inventory.");
    if (
      !report.evidence.some((e) => e.id === page.evidence_id && e.url === page.url && /^[a-f0-9]{64}$/.test(e.sha256))
    )
      throw new Error("A collected page is missing its source record.");
  }
  if (report.reconstruction) {
    if (
      !["bombai-whiterabbitneo-v3-7b:tools", "bombai-collaboration/v1"].includes(report.reconstruction.model) ||
      report.reconstruction.input_scope !== "bounded-public-snapshot" ||
      !/^[a-f0-9]{64}$/.test(report.reconstruction.input_sha256) ||
      !Number.isFinite(Date.parse(report.reconstruction.generated_at))
    )
      throw new Error("Invalid WhiteRabbitNeo reconstruction metadata.");
    if (report.reconstruction.model === "bombai-collaboration/v1") {
      assertTeamMetadata(report.reconstruction.collaboration);
    }
    assertReconstructionPlan(report.reconstruction.plan, report);
  }
  if (JSON.stringify(report).length > 530000) throw new Error("Collected details exceed the prompt size limit.");
}
