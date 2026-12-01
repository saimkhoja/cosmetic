# Backup keys

Every backup (`ops/backup.sh`) is encrypted to **every public key in this folder** (`*.asc`), plus
`clients/<backup name>.asc` for that client's own backups. Only someone with one of the matching **private** keys can
open a backup. GitHub holds only these public halves, so it can make backups but cannot open them with these keys.

While this folder has no `*.asc` file, backups are encrypted with the `BACKUP_PASSPHRASE` secret instead, as before.

| File | Whose | Private half kept |
|---|---|---|
| `owner.asc` | yours: opens every backup | offline, in two safe places, with its passphrase |
| `ci.asc` (optional) | the monthly restore test and "Put back on-order stock" | the GitHub secret `BACKUP_CI_KEY` |
| `clients/<backup name>.asc` (optional) | one client, for their own backups only (e.g. to hand them their data) | by that client |

More than one key means losing one key does not lose the backups. Make a second owner key (e.g. `owner2`, kept by a
partner or in a safe) for that reason.

## Making a key

```bash
ops/backup-key.sh owner              # asks for a passphrase; writes owner.asc here and owner-PRIVATE.asc where you are
ops/backup-key.sh ci --ci            # no passphrase: paste ci-PRIVATE.asc into the BACKUP_CI_KEY secret, then delete it
ops/backup-key.sh client2 --client   # writes clients/client2.asc
```

Commit the new `.asc` file(s) here; the next backups use them. **Never commit a `-PRIVATE.asc` file** (`.gitignore`
stops it, and `ops/backup.sh` refuses to run if a private key is in this folder).

Without `ci.asc` and the `BACKUP_CI_KEY` secret, GitHub cannot open any backup made with keys: the restore test and
"Put back on-order stock" then fail on those backups. That is the safer choice if you prefer to run restores yourself.

## Opening a backup

```bash
BACKUP_KEY_FILE=~/safe/owner-PRIVATE.asc supabase/scripts/restore_backup.sh client2-….dump.gpg "<new database>"
BACKUP_KEY_FILE=~/safe/owner-PRIVATE.asc ops/decrypt.sh client2-….dump.gpg client2.dump   # just the plain dump
```

It asks for the key's passphrase (or set `BACKUP_PASSPHRASE`). Backups from before the keys still open with the old
passphrase: keep `BACKUP_PASSPHRASE` until the last of them has expired (the monthly copies: years).

## Changing keys

Add the new key file, remove the old one, commit. New backups use the new set; **older backups still need the old
private key**, so keep it as long as those backups are kept. If a private key leaks, remove its `.asc` at once; the
backups made before still open with it, so treat them as exposed.
