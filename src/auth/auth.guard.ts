import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { Request } from "express";
import type { User } from "@prisma/client";
import { AuthService } from "./auth.service";

type AuthedRequest = Request & { user?: User };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    if (!header || !header.toLowerCase().startsWith("bearer ")) {
      throw new HttpException({ detail: "No autenticado" }, 401);
    }
    const token = header.slice(header.indexOf(" ") + 1).trim();
    let payload: { sub?: string; email?: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new HttpException({ detail: "Token inválido o expirado" }, 401);
    }
    if (!payload?.sub) {
      throw new HttpException({ detail: "Token inválido o expirado" }, 401);
    }
    const user = await this.auth.getById(Number(payload.sub));
    if (!user) {
      throw new HttpException({ detail: "Usuario no encontrado" }, 401);
    }
    req.user = user;
    return true;
  }
}
