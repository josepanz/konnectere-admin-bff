-- Retención de auditoría (audit.retentionDays): audit_event sigue siendo append-only salvo para la purga, que
-- debe declararse en la transacción con set_config('konnectere.audit_purge', 'on', true). UPDATE sigue prohibido.
-- Compatible hacia atrás (ADR 0013): la versión anterior nunca borra; con la bandera apagada el comportamiento
-- es idéntico al de antes (DELETE rechazado).
CREATE FUNCTION audit_event_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('konnectere.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% es append-only (% no permitido)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER audit_event_no_update_delete ON "audit_event";

CREATE TRIGGER audit_event_no_update_delete
BEFORE UPDATE OR DELETE ON "audit_event"
FOR EACH ROW EXECUTE FUNCTION audit_event_guard();
