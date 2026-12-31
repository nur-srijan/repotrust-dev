export interface ScannerLogger {
  info(objOrMsg: Record<string, unknown> | string, msg?: string): void;
  warn(objOrMsg: Record<string, unknown> | string, msg?: string): void;
  error(objOrMsg: Record<string, unknown> | string, msg?: string): void;
  debug(objOrMsg: Record<string, unknown> | string, msg?: string): void;
}

export const noopLogger: ScannerLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};
