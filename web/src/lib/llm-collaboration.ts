import { ApiError, apiFetch, errorMessage } from "./api-fetch";

export interface CollaborationConfig {
  enabled: boolean;
  use_for_tasks: boolean;
  profile_ids: number[];
  max_parallel: number;
  max_calls: number;
  timeout_seconds: number;
}

export const DEFAULT_COLLABORATION: CollaborationConfig = {
  enabled: false,
  use_for_tasks: false,
  profile_ids: [],
  max_parallel: 3,
  max_calls: 24,
  timeout_seconds: 45,
};

// Real authenticated settings only. A demo must never pretend to store keys or
// configure a team that the live analyzer cannot use.
export async function collaborationConfig(config?: CollaborationConfig): Promise<CollaborationConfig> {
  const response = await apiFetch(
    "/llm/collaboration",
    config
      ? {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(config),
        }
      : undefined,
  );
  if (response.status === 404)
    throw new ApiError("Collaboration support is not loaded. Rebuild/restart the Go backend, then retry.", 404);
  if (!response.ok)
    throw new ApiError(await errorMessage(response, "Unable to load or save the LLM team."), response.status);
  return response.json();
}
