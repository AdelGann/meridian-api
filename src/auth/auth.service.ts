import { HttpException, Injectable } from "@nestjs/common";
import type { User } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { hashPassword, verifyPassword } from "./security";

export type PublicUser = {
  id: number;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: string;
};

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl ?? null,
    role: user.role,
  };
}

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}

  async register(name: string, emailRaw: string, password: string): Promise<User> {
    const email = String(emailRaw ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpException({ detail: "El correo no es válido" }, 422);
    }
    if (!password) {
      throw new HttpException({ detail: "La contraseña es obligatoria" }, 422);
    }
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) {
      throw new HttpException({ detail: "El correo ya está registrado" }, 409);
    }
    return this.prisma.user.create({
      data: {
        name: String(name ?? "").trim() || email.split("@")[0],
        email,
        passwordHash: hashPassword(password),
      },
    });
  }

  async login(emailRaw: string, password: string): Promise<User> {
    const email = String(emailRaw ?? "").trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (
      !user ||
      !user.passwordHash ||
      !verifyPassword(String(password ?? ""), user.passwordHash)
    ) {
      throw new HttpException({ detail: "Credenciales inválidas" }, 401);
    }
    return user;
  }

  async ensureUser(
    emailRaw: string,
    name: string,
    password: string,
    role = "user",
  ): Promise<User> {
    const email = emailRaw.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (existing.role !== role) {
        return this.prisma.user.update({
          where: { id: existing.id },
          data: { role },
        });
      }
      return existing;
    }
    return this.prisma.user.create({
      data: {
        name: (name || "").trim() || email.split("@")[0],
        email,
        passwordHash: hashPassword(password),
        role,
      },
    });
  }

  async getById(userId: number): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }

  async getOrCreateGoogleUser(
    googleId: string,
    emailRaw: string,
    name?: string | null,
    picture?: string | null,
  ): Promise<User> {
    let user = await this.prisma.user.findUnique({ where: { googleId } });
    if (user) return user;

    const email = emailRaw.trim().toLowerCase();
    user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      return this.prisma.user.update({
        where: { id: user.id },
        data: {
          googleId,
          ...(picture ? { avatarUrl: picture } : {}),
        },
      });
    }
    return this.prisma.user.create({
      data: {
        email,
        name: (name || "").trim() || email.split("@")[0],
        googleId,
        avatarUrl: picture ?? null,
      },
    });
  }
}
