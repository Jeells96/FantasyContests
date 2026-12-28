#!/bin/sh
# Deploy the notification worker (built by `npm run worker:build`).
#
# Needs a Cloudflare API token with Workers edit rights, either in
# CLOUDFLARE_API_TOKEN or injected by the environment's network proxy.
# The signing key is a secret set on the worker once; it is not redeployed.
set -e
ACCOUNT=c5d1f3dd6445b4aec35bbbc341bbc0d1
NAME=jarens-push
TOKEN="${CLOUDFLARE_API_TOKEN:-proxy-injected}"
API="https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/scripts/$NAME"
META=$(mktemp)
# keep_bindings: the upload carries no bindings, so keep the signing-key secret as it is.
echo '{"main_module":"worker.js","compatibility_date":"2026-11-01","keep_bindings":["secret_text"]}' > "$META"
curl -sS -X PUT "$API" -H "Authorization: Bearer $TOKEN" \
  -F "metadata=@$META;type=application/json" \
  -F "worker.js=@worker/dist/worker.js;type=application/javascript+module" | grep -q '"success": *true' \
  && echo "deployed $NAME" || { echo "deploy failed"; exit 1; }
rm -f "$META"
