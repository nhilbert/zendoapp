#!/bin/sh
# This repository is public: refuse private files and anything that looks like a secret.
#   scripts/check-secrets.sh            what is staged (pre-commit hook)
#   scripts/check-secrets.sh --tracked  every tracked file (CI)
SECRETS='sk-ant-[A-Za-z0-9_-]{10,}|sk-(proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"(refresh|access)_token" *: *"[^"]{20,}|"secret" *: *"0\.A'
# Zendo's own secrets and tokens with a value, the login proxy's, bearer headers and Azure client secrets.
SECRETS="$SECRETS"'|[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|API_KEY)[A-Z0-9_]*["'"'"']? *[:=] *["'"'"'`]?[A-Za-z0-9+/_=-]{32,}|[Bb]earer +[A-Za-z0-9_-]{32,}|(cookie|client)_secret["'"'"']? *[:=] *["'"'"'][^"'"'"']{16,}|[A-Za-z0-9_-]{3}8Q~[A-Za-z0-9_~.-]{31,}'
FILES='(^|/)(data|exports|backups|before-restore-[^/]*)/|(^|/)\.env($|\.)|\.ics(\.txt)?$|msal-cache|\.db$|\.db-(journal|wal|shm)$|\.db\.[^/]*$|\.sqlite3?$|zendo-export-.*\.json$|zendo-before-.*\.(json|db)$|\.(pem|p12|pfx|key)$'

if [ "$1" = --tracked ]; then
  names=$(git -c core.quotepath=off ls-files)
  hits=$(git grep -lIE -e "$SECRETS" -- . ':(exclude)package-lock.json' ':(exclude)scripts/check-secrets.sh')
else
  names=$(git -c core.quotepath=off diff --cached --name-only --diff-filter=ACMR)
  hits=$(git diff --cached --no-color --no-ext-diff --no-textconv -U0 -- . ':(exclude)package-lock.json' ':(exclude)scripts/check-secrets.sh' | grep -E '^\+' | grep -cE -e "$SECRETS")
  [ "$hits" = 0 ] && hits=
fi
bad=$(printf '%s\n' "$names" | grep -E "$FILES" | grep -vE '(^|/)\.env\.example$')
if [ -n "$bad" ]; then
  printf 'Refusing: private files\n%s\n' "$bad"
  exit 1
fi
if [ -n "$hits" ]; then
  printf 'Refusing: this looks like an API key, token or private key (%s)\n' "$hits"
  exit 1
fi
exit 0
