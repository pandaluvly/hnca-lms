interface PrismaRawErrorMeta {
  code?: unknown;
  message?: unknown;
}

interface PrismaRawError {
  code?: unknown;
  meta?: PrismaRawErrorMeta;
}

export function isSdtTakenError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;

  const { code, meta } = err as PrismaRawError;
  return (
    code === "P2010" &&
    meta?.code === "23505" &&
    typeof meta.message === "string" &&
    meta.message.startsWith("Key (sdt_chuan)=")
  );
}
