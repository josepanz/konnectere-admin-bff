-- Ecosistema de auditoría (eventos + datos antes/después). Migración ADITIVA y compatible hacia atrás (ADR 0013):
-- sólo columnas nullable, índices y una tabla nueva; la versión anterior sigue funcionando sin cambios.

-- 1. audit_event: código, i18n por catálogo, correlación, detalle redactado y cadena hash.
ALTER TABLE "audit_event"
  ADD COLUMN "event_id"      TEXT,
  ADD COLUMN "code"          TEXT,
  ADD COLUMN "result"        TEXT,
  ADD COLUMN "trace_id"      TEXT,
  ADD COLUMN "ip"            TEXT,
  ADD COLUMN "user_agent"    TEXT,
  ADD COLUMN "detail"        JSONB,
  ADD COLUMN "seq"           BIGINT,
  ADD COLUMN "prev_hash"     TEXT,
  ADD COLUMN "hash"          TEXT,
  ADD COLUMN "canon_version" INTEGER,
  ADD CONSTRAINT "audit_event_result_check" CHECK ("result" IS NULL OR "result" IN ('success', 'failure', 'denied')),
  ADD CONSTRAINT "audit_event_code_check" CHECK ("code" IS NULL OR "code" ~ '^[A-Z][A-Z0-9_]{0,63}$');

-- NULL no choca en un índice único: las filas anteriores (sin seq ni event_id) no se ven afectadas.
CREATE UNIQUE INDEX "audit_event_seq_key" ON "audit_event"("seq");
CREATE UNIQUE INDEX "audit_event_source_event_id_key" ON "audit_event"("source", "event_id");
CREATE INDEX "audit_event_source_id_idx" ON "audit_event"("source", "id");
CREATE INDEX "audit_event_code_id_idx" ON "audit_event"("code", "id");
CREATE INDEX "audit_event_trace_id_idx" ON "audit_event"("trace_id");
CREATE INDEX "audit_event_request_id_idx" ON "audit_event"("request_id");
CREATE INDEX "audit_event_resource_type_resource_id_idx" ON "audit_event"("resource_type", "resource_id");

-- 2. data_change: copia central de los cambios de datos de cada BFF (append-only, idempotente por source + seq).
CREATE TABLE "data_change" (
  "id"               UUID         NOT NULL DEFAULT uuidv7(),
  "source"           TEXT         NOT NULL,
  "seq"              BIGINT       NOT NULL,
  "module"           TEXT         NOT NULL,
  "table_name"       TEXT         NOT NULL,
  "record_id"        TEXT         NOT NULL,
  "operation"        CHAR(1)      NOT NULL,
  "version"          INTEGER      NOT NULL,
  "changed_columns"  TEXT[]       NOT NULL DEFAULT ARRAY[]::TEXT[],
  "fields"           JSONB        NOT NULL DEFAULT '[]'::jsonb,
  "old_data"         JSONB,
  "new_data"         JSONB,
  "checksum"         TEXT,
  "prev_signature"   TEXT,
  "change_signature" TEXT,
  "prev_row_hash"    TEXT,
  "row_hash"         TEXT,
  "actor"            TEXT         NOT NULL,
  "reason"           TEXT,
  "trace_id"         TEXT,
  "ip"               TEXT,
  "user_agent"       TEXT,
  "origin"           TEXT,
  "at"               TIMESTAMPTZ(3) NOT NULL,
  "received_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "data_change_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "data_change_operation_check" CHECK ("operation" IN ('I', 'U', 'D'))
);

CREATE UNIQUE INDEX "data_change_source_seq_key" ON "data_change"("source", "seq");
CREATE INDEX "data_change_source_table_name_record_id_seq_idx" ON "data_change"("source", "table_name", "record_id", "seq");
CREATE INDEX "data_change_trace_id_idx" ON "data_change"("trace_id");
CREATE INDEX "data_change_module_table_name_id_idx" ON "data_change"("module", "table_name", "id");
CREATE INDEX "data_change_actor_id_idx" ON "data_change"("actor", "id");
CREATE INDEX "data_change_at_idx" ON "data_change"("at");
CREATE INDEX "data_change_source_id_idx" ON "data_change"("source", "id");

-- Append-only: reutiliza el guard de audit_event (genérico; el DELETE sólo se permite con la bandera de purga).
CREATE TRIGGER data_change_no_update_delete
BEFORE UPDATE OR DELETE ON "data_change"
FOR EACH ROW EXECUTE FUNCTION audit_event_guard();
