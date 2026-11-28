#!/usr/bin/env bash
# Backup lógico diario de la base de datos Supabase (Req. #13 — retención 30 días).
#
# Genera en $BACKUP_DIR/medicita-<UTC>/ :
#   public.dump[.enc]   esquemas de la app (public, private): estructura + datos + permisos/RLS (pg_dump -Fc)
#   auth.dump[.enc]     cuentas de acceso (auth.users, auth.identities), solo datos
#   manifest.txt        fecha, versión de pg_dump y conteo de filas por tabla (para verificar la restauración)
#   SHA256SUMS          sumas de verificación
#
# Variables:
#   SUPABASE_DB_URL      (obligatoria) cadena de conexión Postgres. En GitHub Actions usa el "Session pooler"
#                        (IPv4) y NO la conexión directa (solo IPv6).
#   BACKUP_PASSPHRASE    si se define, los .dump se cifran con AES-256 (openssl) y se borra el texto plano.
#   BACKUP_DIR           destino (por defecto ./backups)
#   RETENTION_DAYS       días de retención local (por defecto 30). En CI la retención la aplica GitHub.
#   BACKUP_SCHEMAS       esquemas a respaldar (por defecto "public private"; los que no existan se omiten)
#   BACKUP_INCLUDE_AUTH  "true" (defecto) respalda auth.users y auth.identities
#   PG_DUMP / PG_RESTORE / PSQL  binarios a usar (el cliente debe ser >= a la versión del servidor)
set -euo pipefail

: "${SUPABASE_DB_URL:?Define SUPABASE_DB_URL (cadena de conexión Postgres de Supabase)}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
BACKUP_SCHEMAS="${BACKUP_SCHEMAS:-public private}"
BACKUP_INCLUDE_AUTH="${BACKUP_INCLUDE_AUTH:-true}"
PG_DUMP="${PG_DUMP:-pg_dump}"
PG_RESTORE="${PG_RESTORE:-pg_restore}"
PSQL="${PSQL:-psql}"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/medicita-$STAMP"
mkdir -p "$OUT"
umask 077 # los respaldos contienen datos clínicos: solo legibles por el dueño

log() { printf '[backup %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

# 1) Esquemas existentes (se ignora el que no exista para que pg_dump no falle)
existing="$("$PSQL" "$SUPABASE_DB_URL" -Atqc "SELECT nspname FROM pg_namespace")"
schema_args=()
for s in $BACKUP_SCHEMAS; do
  if grep -qx "$s" <<<"$existing"; then schema_args+=("--schema=$s"); else log "esquema '$s' no existe: omitido"; fi
done
[ "${#schema_args[@]}" -gt 0 ] || { log "ERROR: ningún esquema para respaldar"; exit 1; }

# 2) Conteo de filas (manifest) tomado ANTES del dump, para comparar al restaurar
log "Contando filas por tabla…"
"$PSQL" "$SUPABASE_DB_URL" -Atq -c "SELECT string_agg(format('SELECT %L AS t, count(*) AS n FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename), ' UNION ALL ' ORDER BY schemaname, tablename) FROM pg_tables WHERE schemaname = 'public'" \
  | "$PSQL" "$SUPABASE_DB_URL" -Atq -f - > "$OUT/row-counts.tmp"

# 3) Dump principal
log "Respaldando esquemas: ${schema_args[*]}"
"$PG_DUMP" "$SUPABASE_DB_URL" --format=custom --no-owner --file="$OUT/public.dump" "${schema_args[@]}"

# 4) Dump de cuentas (solo datos)
if [ "$BACKUP_INCLUDE_AUTH" = "true" ]; then
  log "Respaldando auth.users y auth.identities…"
  "$PG_DUMP" "$SUPABASE_DB_URL" --format=custom --data-only --no-owner \
    --table=auth.users --table=auth.identities --file="$OUT/auth.dump"
fi

# 5) Integridad: el archivo debe ser legible por pg_restore y no estar vacío
for f in "$OUT"/*.dump; do
  [ -s "$f" ] || { log "ERROR: $f está vacío"; exit 1; }
  "$PG_RESTORE" --list "$f" > /dev/null || { log "ERROR: $f no es un dump válido"; exit 1; }
done

# 6) Manifest
{
  echo "fecha_utc=$STAMP"
  echo "pg_dump=$("$PG_DUMP" --version)"
  echo "servidor=$("$PSQL" "$SUPABASE_DB_URL" -Atqc 'SHOW server_version')"
  echo "esquemas=${schema_args[*]}"
  echo "cifrado=$([ -n "${BACKUP_PASSPHRASE:-}" ] && echo si || echo no)"
  echo "--- filas por tabla (public) ---"
  sort "$OUT/row-counts.tmp"
} > "$OUT/manifest.txt"
sort "$OUT/row-counts.tmp" > "$OUT/row-counts.txt"; rm -f "$OUT/row-counts.tmp"

# 7) Cifrado opcional (recomendado SIEMPRE si el respaldo sale de tu máquina)
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  log "Cifrando con AES-256-CBC (PBKDF2)…"
  for f in "$OUT"/*.dump; do
    openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_PASSPHRASE -in "$f" -out "$f.enc"
    rm -f "$f"
  done
else
  log "AVISO: sin BACKUP_PASSPHRASE el respaldo queda en texto plano."
fi

(cd "$OUT" && sha256sum -- * > SHA256SUMS.tmp && mv SHA256SUMS.tmp SHA256SUMS)

# 8) Retención local (en GitHub Actions la retención la define retention-days del artefacto)
if [ "$RETENTION_DAYS" -gt 0 ]; then
  find "$BACKUP_DIR" -maxdepth 1 -type d -name 'medicita-*' -mtime "+$RETENTION_DAYS" -print -exec rm -rf {} + | sed 's/^/[backup] eliminado por retención: /' || true
fi

log "OK -> $OUT ($(du -sh "$OUT" | cut -f1))"
[ -n "${GITHUB_OUTPUT:-}" ] && echo "backup_dir=$OUT" >> "$GITHUB_OUTPUT"
exit 0
