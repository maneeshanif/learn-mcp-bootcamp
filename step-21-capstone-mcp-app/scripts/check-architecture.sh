#!/usr/bin/env bash
# check-architecture.sh: fails when code crosses a boundary written in ARCHITECTURE.md.
#
# Run it from this step's folder:  bash scripts/check-architecture.sh
# It exits 0 only when EVERY rule holds. It exits 1, naming the rule, the file and the line, when a rule is broken.
# It also exits 1 when a folder it needs is missing or a search itself fails (an exit code above 1), because a check
# that cannot look must not pass.
#
# WHAT IT CANNOT CATCH. It searches text, so it cannot see:
#   - a rule broken through a variable or a helper the search does not know (for example a SQL transaction opened with
#     a string built at run time, or a tenant key assembled by hand without the words "org:");
#   - an input schema written over several lines (rule 6 reads only lines that contain "inputSchema");
#   - what code does at run time (for example a tool that ignores the role it was given);
#   - anything in a file type or folder it does not search.
# It is a guard rail, not a proof. The cross-tenant tests and the code review remain the real checks.
#
# Never change a rule here and the code it governs in the same commit: ARCHITECTURE.md is the owner's decision.
set -u
cd "$(dirname "$0")/.." || exit 1

failed=0
fail() { echo "ARCHITECTURE RULE $1 BROKEN: $2"; failed=1; }

for dir in src widgets test; do
  [ -d "$dir" ] || { echo "ARCHITECTURE CHECK CANNOT RUN: folder '$dir' is missing."; exit 1; }
done

# Runs grep; stops the whole check if grep itself fails (exit code 2 or more), prints matching lines as file:line:text.
search() {
  local out status
  out=$(grep -rnE "$@" 2>&1); status=$?
  if [ "$status" -gt 1 ]; then echo "ARCHITECTURE CHECK CANNOT RUN: a search failed: grep $*"; echo "$out"; exit 1; fi
  printf '%s' "$out"
}

# Rule 1. Only src/db.ts opens a database transaction or sets the tenant (BEGIN, set_config, app.tenant_id).
hits=$(search "set_config\(|app\.tenant_id|query\(['\"\`]BEGIN" src --include='*.ts' | grep -v '^src/db.ts:' | grep -vE '^[^:]+:[0-9]+:\s*(//|\*|/\*)')
[ -z "$hits" ] || fail 1 "only src/db.ts may open a transaction or set the tenant. Found elsewhere:"$'\n'"$hits"

# Rule 2. Only src/db.ts imports the database driver as a VALUE. A type-only import ("import type ... from pg") is fine.
hits=$(search "^import[[:space:]].*from[[:space:]]+[\"']pg[\"']" src --include='*.ts' | grep -v '^src/db.ts:' | grep -vE ':[0-9]+:import[[:space:]]+type[[:space:]]')
[ -z "$hits" ] || fail 2 "only src/db.ts may import the pg driver (type-only imports are allowed). Found:"$'\n'"$hits"

# Rule 3. Tools, resources, widgets and prompts never touch the driver at all, not even for types, and never call new Client.
hits=$(search "from[[:space:]]+[\"']pg[\"']|new Client\(" src --include='*-tools.ts' --include='widgets.ts' --include='skills.ts' --include='widget-tools.ts')
[ -z "$hits" ] || fail 3 "tool, widget and skill files must not import the database driver. Found:"$'\n'"$hits"

# Rule 4. Durable Object names are built only from the tenant helper. idFromName/getByName may appear only in the files that
# own the objects' addressing, and each of those files must use tenantObjectName.
hits=$(search "idFromName\(|getByName\(" src --include='*.ts' | grep -vE '^src/(index|rate-limit|event-consumer)\.ts:' | grep -vE '^[^:]+:[0-9]+:\s*(//|\*|/\*)')
[ -z "$hits" ] || fail 4 "Durable Object names may only be built in src/index.ts, src/rate-limit.ts and src/event-consumer.ts. Found:"$'\n'"$hits"
for f in src/index.ts src/rate-limit.ts src/event-consumer.ts; do
  grep -q "tenantObjectName" "$f" || fail 4 "$f addresses a Durable Object but does not use tenantObjectName."
done

# Rule 5. KV keys are built only with tenantKey: a KV call (.get/.put/.delete on SETTINGS_KV or a settings KV) in src may only be in src/settings.ts.
hits=$(search "SETTINGS_KV\.(get|put|delete|list)|settingsKv\.(get|put|delete|list)" src --include='*.ts' | grep -v '^src/settings.ts:')
[ -z "$hits" ] || fail 5 "only src/settings.ts may read or write the settings KV (it builds keys with tenantKey). Found:"$'\n'"$hits"

# Rule 6. No tool input schema has a company or user field. (Reads only lines that contain inputSchema.)
hits=$(search "inputSchema.*(org_?id|org_?Id|user_?id|user_?Id)" src --include='*.ts')
[ -z "$hits" ] || fail 6 "a tool input schema asks for a company or user id. The company and user come only from the verified token. Found:"$'\n'"$hits"

# Rule 7. Secrets are read from env only where they are used: src/index.ts and src/auth.ts.
hits=$(search "env\.(BETTER_AUTH_SECRET|REQUEST_STATE_KEY)" src --include='*.ts' | grep -vE '^src/(index|auth)\.ts:')
[ -z "$hits" ] || fail 7 "secrets may be read from env only in src/index.ts and src/auth.ts. Found:"$'\n'"$hits"

# Rule 8. Nothing imports another step's code, and the browser widgets never import server code.
hits=$(search "from[[:space:]]+[\"'](\.\./)+step-[0-9]" src test scripts widgets --include='*.ts' --include='*.tsx')
[ -z "$hits" ] || fail 8 "code must not import across step folders. Found:"$'\n'"$hits"
hits=$(search "from[[:space:]]+[\"']\.\./\.\./src" widgets --include='*.ts' --include='*.tsx')
[ -z "$hits" ] || fail 8 "widgets run in the browser and must not import server code from src/. Found:"$'\n'"$hits"

if [ "$failed" -ne 0 ]; then
  echo
  echo "ARCHITECTURE CHECK FAILED. Fix the code, or change the rule in ARCHITECTURE.md as a separate decision."
  exit 1
fi
echo "Architecture check passed: all 8 rules hold."
