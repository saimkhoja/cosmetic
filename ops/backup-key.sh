#!/usr/bin/env bash
# Makes a key pair for the backups (ops/backup-keys/README.md explains which ones you need).
#
#   ops/backup-key.sh <name>                   a key for every backup: your own, kept offline, with a passphrase
#   ops/backup-key.sh <name> --ci              the key the monthly restore test opens backups with (no passphrase;
#                                              its private half goes in the GitHub secret BACKUP_CI_KEY)
#   ops/backup-key.sh <folder> --client        an extra key for one client's backups only (e.g. to hand that client)
#
# The public half goes into ops/backup-keys/ (commit it: the next backups are encrypted to it). The PRIVATE half is
# written to <name>-PRIVATE.asc in the current folder: move it somewhere safe and off this computer (two places).
# Without it, the backups made for this key cannot be opened. It never goes into the repository.
# NEW_KEY_PASSPHRASE answers the passphrase question (for the tests); otherwise you are asked.
set -euo pipefail
NAME=${1:?usage: backup-key.sh <name> [--ci | --client]}; KIND=${2:-}
[[ $NAME =~ ^[a-z0-9-]{2,40}$ ]] || { echo "The name: 2 to 40 lowercase letters, digits or hyphens"; exit 2; }
[[ -z $KIND || $KIND == --ci || $KIND == --client ]] || { echo "usage: backup-key.sh <name> [--ci | --client]"; exit 2; }
KEYS=${BACKUP_KEYS_DIR:-$(cd "$(dirname "$0")" && pwd)/backup-keys}
if [[ $KIND == --client ]]; then PUB="$KEYS/clients/$NAME.asc"; else PUB="$KEYS/$NAME.asc"; fi
PRIV="$PWD/$NAME-PRIVATE.asc"
[[ ! -e $PUB ]] || { echo "$PUB already exists. To replace a key, delete that file first (backups already made keep needing the old key)."; exit 1; }
[[ ! -e $PRIV ]] || { echo "$PRIV already exists: not overwritten."; exit 1; }

if [[ $KIND == --ci ]]; then
  pass=""
elif [[ -n ${NEW_KEY_PASSPHRASE:-} ]]; then
  pass=$NEW_KEY_PASSPHRASE
else
  read -r -s -p "A passphrase for the private key (long; 5+ random words): " pass; echo
  read -r -s -p "The same again: " again; echo
  [[ $pass == "$again" ]] || { echo "They differ. Nothing was made."; exit 1; }
fi
[[ $KIND == --ci || ${#pass} -ge 12 ]] || { echo "Use a longer passphrase (12 characters or more). Nothing was made."; exit 1; }

HOME_DIR=$(mktemp -d); trap 'rm -rf "$HOME_DIR"' EXIT; chmod 700 "$HOME_DIR"
g() { gpg --homedir "$HOME_DIR" --quiet --batch --pinentry-mode loopback --passphrase-fd 0 "$@"; }
uid="QuickSales backups: $NAME"
g --quick-gen-key "$uid" ed25519 cert never <<< "$pass"
fpr=$(gpg --homedir "$HOME_DIR" --quiet --list-keys --with-colons "$uid" 2>/dev/null | awk -F: '/^fpr:/ {print $10; exit}')
g --quick-add-key "$fpr" cv25519 encr never <<< "$pass"
mkdir -p "$(dirname "$PUB")"
gpg --homedir "$HOME_DIR" --quiet --armor --export "$fpr" > "$PUB" 2>/dev/null
(umask 077; g --armor --export-secret-keys "$fpr" > "$PRIV" <<< "$pass")
echo "Made the key \"$uid\" ($fpr)."
echo "  Public half:  $PUB  (commit it; the next backups are encrypted to it)"
echo "  PRIVATE half: $PRIV"
if [[ $KIND == --ci ]]; then
  echo "  Put the whole PRIVATE file's text in the GitHub secret BACKUP_CI_KEY, then delete the file."
else
  echo "  Keep it (and its passphrase) safe, off this computer, in two places. Without it these backups cannot be opened."
fi
