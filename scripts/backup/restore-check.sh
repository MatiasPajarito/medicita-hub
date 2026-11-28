#!/usr/bin/env bash
# Prueba de restauración: demuestra que un respaldo SIRVE (un backup sin restauración probada no es un backup).
#
# Restaura un respaldo en una base DESECHABLE y compara el conteo de filas contra manifest/row-counts.txt.
#
# Uso:
#   RESTORE_DB_URL=postgres://postgres:pass@localhost:5432/scratch \
#   [BACKUP_PASSPHRASE=...] scripts/backup/restore-check.sh backups/medicita-20261127T070000Z
#
# SEGURIDAD: se niega a correr contra hosts de Supabase (para no pisar producción por error).
# La base destino debe ser una instancia vacía de Postgres; el script crea roles/funciones "stub"
# (anon, authenticated, service_role, auth.uid()) que en Supabase ya existen.
set -euo pipefail

DIR="${1:?Indica la carpeta del respaldo (ej. backups/medicita-20261127T070000Z)}"
: "${RESTORE_DB_URL:?Define RESTORE_DB_URL (base de datos desechable)}"
PG_RESTORE="${PG_RESTORE:-pg_restore}"
PSQL="${PSQL:-psql}"

if [[ "$RESTORE_DB_URL" == *supabase.co* || "$RESTORE_DB_URL" == *supabase.com* ]] && [ "${FORCE_SUPABASE_TARGET:-}" != "yes" ]; then
  echo "ERROR: RESTORE_DB_URL apunta a Supabase. Esta verificación es solo para bases desechables." >&2
  exit 2
fi

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
umask 077

if [ -f "$DIR/public.dump.enc" ]; then
  : "${BACKUP_PASSPHRASE:?El respaldo está cifrado: define BACKUP_PASSPHRASE}"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$DIR/public.dump.enc" -out "$WORK/public.dump"
  [ -f "$DIR/auth.dump.enc" ] && openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$DIR/auth.dump.enc" -out "$WORK/auth.dump"
else
  cp "$DIR/public.dump" "$WORK/public.dump"
  [ -f "$DIR/auth.dump" ] && cp "$DIR/auth.dump" "$WORK/auth.dump"
fi

echo "[restore-check] Verificando sumas SHA256…"
(cd "$DIR" && sha256sum --check --quiet SHA256SUMS)

echo "[restore-check] Preparando base desechable (roles y auth.uid() de Supabase)…"
"$PSQL" "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN SUPERUSER; END IF;
END $$;
-- Base desechable: se recrean los esquemas base de Supabase y se fija search_path
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS private CASCADE;
CREATE SCHEMA IF NOT EXISTS public;
CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY,
  email text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);
CREATE SCHEMA IF NOT EXISTS storage;
CREATE SCHEMA IF NOT EXISTS extensions;
GRANT ALL ON SCHEMA public TO public;
GRANT USAGE ON SCHEMA public, private, auth, storage, extensions TO anon, authenticated, service_role;
SET search_path TO public, extensions, auth;
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET search_path TO public, extensions, auth', current_database());
END $$;
ALTER ROLE CURRENT_USER SET search_path TO public, extensions, auth;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public; -- restricción anti-solape de citas (EXCLUDE USING gist)
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'authenticated'::text $$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
SQL

echo "[restore-check] Restaurando public.dump…"
"$PG_RESTORE" --no-owner -f "$WORK/public.sql.raw" "$WORK/public.dump"
{
  echo "SET session_replication_role = replica;"
  echo "SET search_path TO public, extensions, auth;"
  sed -E \
    -e "s/set_config\('search_path', '', false\)/set_config('search_path', 'public, extensions, auth', false)/g" \
    -e 's/^CREATE SCHEMA (public|private);$/CREATE SCHEMA IF NOT EXISTS \1;/g' \
    -e '/NOT VALID/! s/(FOREIGN KEY \([^)]+\) REFERENCES auth\.users\([^)]+\)[^;]*);$/\1 NOT VALID;/g' \
    "$WORK/public.sql.raw"
} > "$WORK/public.sql"
"$PSQL" "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -q -f "$WORK/public.sql"

if [ -f "$WORK/auth.dump" ]; then
  "$PG_RESTORE" --list "$WORK/auth.dump" > /dev/null
  echo "[restore-check] auth.dump legible (cuentas: se restauran solo en un proyecto Supabase real)."
fi

echo "[restore-check] Comparando conteo de filas con el manifest…"
"$PSQL" "$RESTORE_DB_URL" -Atq -c "SELECT string_agg(format('SELECT %L AS t, count(*) AS n FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename), ' UNION ALL ' ORDER BY schemaname, tablename) FROM pg_tables WHERE schemaname = 'public'" \
  | "$PSQL" "$RESTORE_DB_URL" -Atq -f - | sort > "$WORK/restored-counts.txt"

if diff -u "$DIR/row-counts.txt" "$WORK/restored-counts.txt"; then
  echo "[restore-check] OK: $(wc -l < "$WORK/restored-counts.txt") tablas restauradas con el mismo número de filas."
else
  echo "[restore-check] ERROR: el conteo de filas restaurado NO coincide con el respaldo." >&2
  exit 1
fi
