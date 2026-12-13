import { HttpException, HttpStatus, NotFoundException } from '@nestjs/common';

export const SOURCE_UNAVAILABLE_TYPE = 'https://konnectere.dev/problems/audit-source-unavailable';

/** La fuente existe pero no responde (503 con `type` `.../audit-source-unavailable`). */
export class AuditSourceUnavailableException extends HttpException {
  constructor(readonly sourceId: string) {
    super(
      `La fuente de auditoría "${sourceId}" no está disponible`,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}

export class UnknownAuditSourceException extends NotFoundException {
  constructor(sourceId: string) {
    super(`Fuente de auditoría desconocida o desactivada: ${sourceId}`);
  }
}
