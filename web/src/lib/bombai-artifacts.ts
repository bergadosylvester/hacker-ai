import { BLUEPRINT_FILE, type Blueprint, mergeBlueprints, normalizeTarget, parseBlueprint } from "./bombai";

interface WorkspaceClient {
  workspaceList(path: string): Promise<{ entries: { name: string; dir: boolean }[] }>;
  workspaceRead(path: string): Promise<{ content?: string; binary: boolean; too_large?: boolean }>;
}

export interface BlueprintReview {
  blueprint: Blueprint | null;
  artifacts: string[];
  errors: string[];
  pendingRuns: number;
}

const notFound = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error && error.status === 404;

/** Only inspect known task/run locations, never a model-supplied file path. */
export async function loadBlueprintArtifacts(
  client: WorkspaceClient,
  taskId: string,
  target: string,
): Promise<BlueprintReview> {
  if (!/^[1-9]\d*$/.test(taskId)) throw new Error("Invalid task ID.");
  normalizeTarget(target);
  const review: BlueprintReview = { blueprint: null, artifacts: [], errors: [], pendingRuns: 0 };
  let entries: { name: string; dir: boolean }[];
  try {
    entries = (await client.workspaceList(`tasks/${taskId}`)).entries;
  } catch (error) {
    if (notFound(error)) return review;
    throw error;
  }
  const runs = entries
    .filter((e) => e.dir && /^(main|i[1-9]\d*)$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  if (runs.length > 200)
    throw new Error("This task exceeds the 200-run review limit; export and review its workspace directly.");
  const artifacts: { run: string; path: string; blueprint: Blueprint }[] = [];
  let totalBytes = 0;
  // Batches bound network fan-out. Collect all errors; never export an apparently
  // complete result after silently dropping a corrupt or unreadable run.
  for (let i = 0; i < runs.length; i += 6) {
    await Promise.all(
      runs.slice(i, i + 6).map(async ({ name: run }) => {
        const path = `tasks/${taskId}/${run}/${BLUEPRINT_FILE}`;
        let file: Awaited<ReturnType<WorkspaceClient["workspaceRead"]>>;
        try {
          file = await client.workspaceRead(path);
        } catch (error) {
          if (notFound(error)) {
            review.pendingRuns++;
            return;
          }
          review.errors.push(`${path}: ${error instanceof Error ? error.message : "Could not read artifact."}`);
          return;
        }
        try {
          if (file.binary || file.too_large || typeof file.content !== "string")
            throw new Error("Artifact is binary, too large or empty.");
          totalBytes += file.content.length;
          if (totalBytes > 5_000_000) throw new Error("Combined artifacts exceed the 5 MB review limit.");
          artifacts.push({ run, path, blueprint: parseBlueprint(file.content, { taskId, target }) });
        } catch (error) {
          review.errors.push(`${path}: ${error instanceof Error ? error.message : "Invalid artifact."}`);
        }
      }),
    );
  }
  artifacts.sort((a, b) => a.run.localeCompare(b.run, "en", { numeric: true }));
  review.artifacts = artifacts.map((a) => a.path);
  review.errors.sort();
  if (artifacts.length && !review.errors.length) review.blueprint = mergeBlueprints(artifacts);
  return review;
}
