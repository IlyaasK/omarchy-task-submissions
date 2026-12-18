#!/bin/bash
# Verifier wrapper: lock down verifier-owned output first, then run the
# untrusted candidate check in a nobody-owned Node process with a nonce.
set -u
umask 077

LOG_DIR=/logs/verifier
/usr/bin/mkdir -p "$LOG_DIR" 2>/dev/null
/usr/bin/chown root:root "$LOG_DIR" 2>/dev/null
/usr/bin/chmod 0700 "$LOG_DIR" 2>/dev/null
printf '0\n' > "$LOG_DIR/reward.txt" 2>/dev/null
/usr/bin/chown root:root "$LOG_DIR/reward.txt" 2>/dev/null
/usr/bin/chmod 0600 "$LOG_DIR/reward.txt" 2>/dev/null

VERIFIER_DIR=$(/usr/bin/mktemp -d /tmp/omarchy-verifier.XXXXXX) || exit 0
/usr/bin/chmod 0700 "$VERIFIER_DIR"
/usr/bin/cp /tests/check.js "$VERIFIER_DIR/check.js" || exit 0
/usr/bin/chmod 0400 "$VERIFIER_DIR/check.js"
/usr/bin/chmod 0700 /tests 2>/dev/null || true

# Read the protected verifier source as root and pass it to Node with -e so
# the unprivileged Node process needs no access to the root-only copy.
CHECK_SOURCE="$(<"$VERIFIER_DIR/check.js")"
if [ "${CHECK_SOURCE:0:2}" = "#!" ]; then
  CHECK_SOURCE="${CHECK_SOURCE#*$'\n'}"
fi
if [ -z "$CHECK_SOURCE" ]; then
  /usr/bin/rm -rf "$VERIFIER_DIR"
  exit 0
fi

OUT_FILE=$(/usr/bin/mktemp /tmp/omarchy-verifier-out.XXXXXX) || {
  /usr/bin/rm -rf "$VERIFIER_DIR"
  exit 0
}
ERR_FILE=$(/usr/bin/mktemp /tmp/omarchy-verifier-err.XXXXXX) || {
  /usr/bin/rm -f "$OUT_FILE"
  /usr/bin/rm -rf "$VERIFIER_DIR"
  exit 0
}
/usr/bin/chown root:root "$OUT_FILE" "$ERR_FILE" 2>/dev/null
/usr/bin/chmod 0600 "$OUT_FILE" "$ERR_FILE"

NONCE=$(/usr/bin/head -c 24 /dev/urandom | /usr/bin/od -An -tx1 | /usr/bin/tr -d ' \n')

cd /tmp || true
printf '%s\n' "$NONCE" | /usr/bin/env -i \
  PATH=/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin \
  HOME=/tmp \
  LC_ALL=C.UTF-8 \
  /usr/bin/setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs \
  /usr/local/bin/node -e "$CHECK_SOURCE" \
  >"$OUT_FILE" 2>"$ERR_FILE"
NODE_RC=$?

LAST_LINE=""
if [ -s "$OUT_FILE" ]; then
  LAST_LINE=$(/usr/bin/tail -n 1 "$OUT_FILE")
fi

if [ "$NODE_RC" -eq 0 ] && [ -n "$NONCE" ] && [ "$LAST_LINE" = "VERIFIER_PASS:$NONCE" ]; then
  printf '1\n' > "$LOG_DIR/reward.txt" 2>/dev/null
else
  echo "osd-ipc-invalid-payload: verifier failed (node exit $NODE_RC)" >&2
  /usr/bin/tail -n 50 "$ERR_FILE" >&2 2>/dev/null || true
fi

/usr/bin/rm -f "$OUT_FILE" "$ERR_FILE"
/usr/bin/rm -rf "$VERIFIER_DIR"
exit 0
