import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import type { Response } from "express";

/** Mantiene el formato de error de la API anterior: { "detail": "..." }. */
@Catch()
export class DetailExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      let detail = exception.message;
      if (typeof payload === "string") {
        detail = payload;
      } else if (payload && typeof payload === "object") {
        const p = payload as Record<string, unknown>;
        if (typeof p.detail === "string") detail = p.detail;
        else if (Array.isArray(p.message) && typeof p.message[0] === "string")
          detail = p.message[0];
        else if (typeof p.message === "string") detail = p.message;
      }
      res.status(status).json({ detail });
      return;
    }

    res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ detail: "Error interno" });
  }
}
