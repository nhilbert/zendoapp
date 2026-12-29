#!/bin/sh
# This repository is public: refuse private files and anything that looks like a secret.
#   scripts/check-secrets.sh            what is staged (pre-commit hook)
#   scripts/check-secrets.sh --tracked  every tracked file (CI)
SECRETS='sk-ant-[A-Za-z0-9_-]{10,}|sk-(proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"(refresh|access)_token" *: *"[^"]{20,}|"secret" *: *"0\.A'
FILES='(^|/)data/|(^|/)\.env($|\.)|\.ics$|msal-cache|\.db$|\.db-(journal|wal|shm)$|\.sqlite3?$|zendo-export-.*\.json$|zendo-before-.*\.(json|db)$|\.(pem|p12|pfx|key)$'

if [ "$1" = --tracked ]; then
  names=$(git -c core.quotepath=off ls-files)
  hits=$(git grep -lIE -e "$SECRETS" -- . ':(exclude)package-lock.json' ':(exclude)scripts/check-secrets.sh')
else
  names=$(git -c core.quotepath=off diff --cached --name-only --diff-filter=ACMR)
  hits=$(git diff --cached -U0 -- . ':(exclude)package-lock.json' ':(exclude)scripts/check-secrets.sh' | grep -E '^\+' | grep -cE -e "$SECRETS")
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
