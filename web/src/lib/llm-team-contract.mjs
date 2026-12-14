/** Validate model provenance before rendering or exporting it. */
export function assertTeamMetadata(team) {
  const member = (value) =>
    value &&
    Number.isSafeInteger(value.id) &&
    value.id > 0 &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    value.name.length <= 500 &&
    typeof value.model === "string" &&
    value.model.length > 0 &&
    value.model.length <= 500;
  if (
    team?.schema_version !== "bombai.collaboration/v1" ||
    !Array.isArray(team.requested_profiles) ||
    team.requested_profiles.length < 1 ||
    team.requested_profiles.length > 16 ||
    !team.requested_profiles.every(member) ||
    new Set(team.requested_profiles.map((p) => p.id)).size !== team.requested_profiles.length ||
    !Array.isArray(team.participants) ||
    !team.participants.length ||
    team.participants.length > team.requested_profiles.length ||
    !team.participants.every(member) ||
    new Set(team.participants.map((p) => p.id)).size !== team.participants.length ||
    !team.participants.every((p) =>
      team.requested_profiles.some(
        (requested) => requested.id === p.id && requested.name === p.name && requested.model === p.model,
      ),
    ) ||
    !Number.isInteger(team.calls) ||
    team.calls < 1 ||
    team.calls > 64 ||
    !Array.isArray(team.events) ||
    team.events.length !== team.calls ||
    !team.events.every(
      (event, index) =>
        event.sequence === index + 1 &&
        team.requested_profiles.some((p) => p.id === event.profile_id && p.name === event.profile_name) &&
        ["analysis", "review", "synthesis"].includes(event.stage) &&
        ["completed", "unavailable", "cannot_supply", "invalid_output"].includes(event.status),
    ) ||
    !Array.isArray(team.review_issues) ||
    team.review_issues.length > 128 ||
    !team.review_issues.every((issue) => typeof issue === "string" && issue.length <= 600) ||
    typeof team.independent_review !== "boolean" ||
    typeof team.degraded !== "boolean"
  )
    throw new Error("Invalid collaboration metadata.");
  if (
    team.independent_review &&
    (!Array.isArray(team.reviews) ||
      !team.reviews.some(
        (review) =>
          team.participants.some((p) => p.id === review.profile?.id) &&
          team.participants.some((p) => p.id === review.reviewed_profile_id) &&
          review.profile.id !== review.reviewed_profile_id,
      ))
  )
    throw new Error("Invalid independent review provenance.");
}
