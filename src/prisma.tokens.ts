/** Cliente Prisma sin extender (ciclo de vida, DataAuditService y relay). */
export const PRISMA_RAW = Symbol('PRISMA_RAW');
/** Cliente Prisma con `auditPrisma`: las escrituras toman el contexto de auditoría de la request. */
export const PRISMA_CLIENT = Symbol('PRISMA_CLIENT');
