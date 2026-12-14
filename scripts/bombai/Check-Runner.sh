#!/bin/sh
# Run inside the backend: use its configured token, keeping it out of argv/logs.
set -eu
if [ "${ARTEX_SANDBOX:-required}" != required ]; then
    echo 'Runner check requires ARTEX_SANDBOX=required.' >&2
    exit 43
fi
case "${ARTEX_RUNNER_URL:-}" in
    http://artex-runner:8789|http://artex-runner:8789/) ;;
    *) echo 'Runner URL differs from the local Compose service; manual configuration review is required.' >&2; exit 43 ;;
esac
if [ -z "${ARTEX_RUNNER_TOKEN:-}" ]; then
    echo 'The backend runner token is empty.' >&2
    exit 43
fi
if ! status=$(printf 'Authorization: Bearer %s\n' "$ARTEX_RUNNER_TOKEN" |
    curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}' \
        --header @- -- "${ARTEX_RUNNER_URL%/}/v1/health"); then
    echo 'Runner health request could not complete.' >&2
    exit 42
fi
printf 'Runner health HTTP %s\n' "$status"
case "$status" in
    200) exit 0 ;;
    401) exit 41 ;;
    *) exit 42 ;;
esac
