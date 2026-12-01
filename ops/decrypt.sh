#!/usr/bin/env bash
# Opens an encrypted backup (.dump.gpg). Used by restore_backup.sh, ops/restore-test.sh and restore-on-order.yml.
#
#   ops/decrypt.sh <backup.dump.gpg> <output.dump>
#
# Backups since ops/backup-keys/ has keys are encrypted to those keys; older ones with the passphrase. Give whichever
# opens this file:
#   BACKUP_KEY_FILE  a private key file (e.g. owner-PRIVATE.asc, made by ops/backup-key.sh), or
#   BACKUP_KEY       the private key itself (in GitHub: the BACKUP_CI_KEY secret), and/or
#   BACKUP_PASSPHRASE the passphrase of an older backup, or of the private key.
# With none of them set, gpg uses your own keyring and asks for what it needs.
set -euo pipefail
IN=${1:?usage: decrypt.sh <backup.dump.gpg> <output.dump>}; OUT=${2:?output}
[[ -f $IN ]] || { echo "No such file: $IN" >&2; exit 1; }
if [[ -z ${BACKUP_KEY_FILE:-}${BACKUP_KEY:-}${BACKUP_PASSPHRASE:-} ]]; then
  exec gpg --quiet --yes --decrypt --output "$OUT" "$IN"
fi
# a keyring of its own, thrown away afterwards: the key is never left on the machine
HOME_DIR=$(mktemp -d); trap 'rm -rf "$HOME_DIR"' EXIT; chmod 700 "$HOME_DIR"
g() { gpg --homedir "$HOME_DIR" --quiet --batch --pinentry-mode loopback "$@"; }
if [[ -n ${BACKUP_KEY_FILE:-} ]]; then
  [[ -f $BACKUP_KEY_FILE ]] || { echo "BACKUP_KEY_FILE: no such file: $BACKUP_KEY_FILE" >&2; exit 1; }
  g --passphrase-fd 0 --import "$BACKUP_KEY_FILE" <<< "${BACKUP_PASSPHRASE:-}" 2>/dev/null || { echo "BACKUP_KEY_FILE is not a key gpg can read" >&2; exit 1; }
fi
if [[ -n ${BACKUP_KEY:-} ]]; then
  g --passphrase-fd 0 --import <(printf '%s\n' "$BACKUP_KEY") <<< "${BACKUP_PASSPHRASE:-}" 2>/dev/null || { echo "BACKUP_KEY is not a key gpg can read" >&2; exit 1; }
fi
if ! g --yes --passphrase-fd 0 --decrypt --output "$OUT" "$IN" <<< "${BACKUP_PASSPHRASE:-}" 2>"$HOME_DIR/err"; then
  rm -f "$OUT"
  if grep -q 'No secret key' "$HOME_DIR/err"; then echo "None of the keys given opens $(basename "$IN") (it was encrypted to other keys)." >&2
  elif grep -qi 'bad passphrase\|bad session key' "$HOME_DIR/err"; then echo "Wrong passphrase for $(basename "$IN")." >&2
  else echo "Cannot open $(basename "$IN"): $(head -c 300 "$HOME_DIR/err")" >&2; fi
  exit 1
fi
