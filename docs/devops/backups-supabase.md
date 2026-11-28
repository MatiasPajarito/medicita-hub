# Req. #13 — Backups automáticos diarios de Supabase (retención 30 días)

## Resumen

| Aspecto | Decisión |
| :-- | :-- |
| Frecuencia | Diaria, 07:00 UTC (03:00/04:00 hora de Chile, fuera del horario de servicio) |
| Mecanismo | GitHub Actions (`.github/workflows/backup-supabase.yml`) → `scripts/backup/backup-supabase.sh` (`pg_dump`) |
| Contenido | Esquemas `public` y `private` (estructura, datos, RLS, permisos, funciones) + `auth.users` y `auth.identities` |
| Cifrado | AES-256-CBC (PBKDF2, 600 000 iteraciones) con `BACKUP_PASSPHRASE`; se descarta el texto plano |
| Almacenamiento y retención | Artefacto de GitHub con `retention-days: 30` (GitHub borra solo los más antiguos) |
| Verificación | Cada respaldo se **restaura automáticamente** en un Postgres desechable y se comparan las filas por tabla con el manifest |
| Alerta de fallo | GitHub notifica el workflow fallido; opcional: *heartbeat* hacia BetterStack/UptimeRobot que avisa si **no** corre |

> **¿Por qué no basta con los backups propios de Supabase?** Dependen del plan (el plan gratuito no los incluye y los de pago tienen una retención definida por el plan).
> Esta solución cumple la retención de 30 días del requerimiento de forma independiente y verificable. Si el equipo contrata un plan con backups gestionados, estos
> se complementan (no se reemplazan).

## Puesta en marcha

1. **El repositorio debe ser privado** (los respaldos contienen datos de salud, aunque cifrados).
2. Obtén la cadena de conexión: Supabase → *Project Settings → Database → Connection string → **Session pooler*** (puerto 5432).
   Los runners de GitHub solo tienen IPv4 y la conexión directa de Supabase es IPv6.
3. En GitHub → *Settings → Secrets and variables → Actions*:
   - `SUPABASE_DB_URL` = la cadena anterior con la contraseña de la base de datos.
   - `BACKUP_PASSPHRASE` = frase aleatoria larga (≥ 20 caracteres). **Guárdala en un gestor de contraseñas**; sin ella no se puede restaurar.
   - (opcional) `BACKUP_HEARTBEAT_URL` = URL de heartbeat del monitor.
4. *Actions → Backup diario Supabase → Run workflow* para la primera ejecución y revisar que termine en verde.

## Uso manual (local)

```bash
export SUPABASE_DB_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres'
export BACKUP_PASSPHRASE='<frase>'
./scripts/backup/backup-supabase.sh          # crea backups/medicita-<fecha>/  (la carpeta backups/ está en .gitignore)
```

Requiere `pg_dump`/`psql`/`openssl`. El cliente `pg_dump` debe ser de versión **igual o mayor** a la del servidor Supabase (`postgresql-client-17`).

## Restaurar

### A. Probar que el respaldo sirve (base desechable) — recomendado mensualmente
```bash
docker run -d --name pg -e POSTGRES_PASSWORD=x -p 5433:5432 postgres:17
gh run download <run-id> -n supabase-backup-<run-id> -D backups/   # o descarga el artefacto desde la web
RESTORE_DB_URL=postgresql://postgres:x@localhost:5433/postgres BACKUP_PASSPHRASE='<frase>' \
  ./scripts/backup/restore-check.sh backups/medicita-<fecha>
```
Imprime `OK: N tablas restauradas con el mismo número de filas`. El script **se niega** a ejecutarse contra hosts de Supabase.

### B. Recuperación real tras un desastre
1. Crear un proyecto Supabase nuevo (o dejar vacío el afectado) y volver a aplicar `supabase/migrations/` **o** restaurar el dump completo.
2. Descifrar: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in public.dump.enc -out public.dump`
3. Restaurar los datos: `pg_restore --dbname "$NEW_DB_URL" --no-owner --clean --if-exists public.dump`
4. Cuentas de acceso: descifrar `auth.dump.enc` y `pg_restore --data-only --dbname "$NEW_DB_URL" auth.dump` (restaura `auth.users` e `identities`; las sesiones activas no se recuperan).
5. Verificar: filas por tabla contra `manifest.txt`, iniciar sesión con una cuenta de prueba y abrir *Mi agenda*.
6. Actualizar `VITE_SUPABASE_URL` / claves si cambió el proyecto, y redesplegar.

> **Objetivos:** RPO ≤ 24 h (frecuencia diaria); RTO estimado < 1 h (descargar, descifrar, restaurar, redesplegar).

## Límites conocidos

- Respaldo **lógico** de la base de datos: no incluye *Storage* (fotos/archivos) ni la configuración de Auth (proveedores, plantillas de correo). Si se usan, documentar su exportación aparte.
- Retención por artefactos de GitHub: sujeta a la cuota de almacenamiento del plan. La base actual es pequeña (decenas de KB); vigilar el tamaño si crece.
  Para retención a largo plazo, subir además a un bucket (S3/R2) con regla de ciclo de vida de 30 días.
- Los respaldos cifrados son tan seguros como `BACKUP_PASSPHRASE`: rotarla ante cualquier sospecha (los respaldos anteriores siguen requiriendo la frase antigua).
