import {
  Body,
  Controller,
  Get,
  HttpException,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import type { Request, Response } from "express";
import type { User } from "@prisma/client";
import { AuthGuard } from "./auth.guard";
import { AuthService, toPublicUser } from "./auth.service";
import { randomBytes } from "node:crypto";

type AuthedRequest = Request & { user?: User };

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private env(key: string, fallback = ""): string {
    return this.config.get<string>(key) ?? fallback;
  }

  private issueToken(user: User): string {
    const ttlHours = Number(this.env("TOKEN_TTL_HOURS", "168")) || 168;
    return this.jwt.sign(
      { sub: String(user.id), email: user.email },
      { expiresIn: ttlHours * 3600 },
    );
  }

  private authResponse(user: User) {
    return {
      access_token: this.issueToken(user),
      token_type: "bearer",
      user: toPublicUser(user),
    };
  }

  @Post("register")
  async register(@Body() body: Record<string, unknown>) {
    const user = await this.auth.register(
      String(body?.name ?? ""),
      String(body?.email ?? ""),
      String(body?.password ?? ""),
    );
    return this.authResponse(user);
  }

  @Post("login")
  async login(@Body() body: Record<string, unknown>) {
    const user = await this.auth.login(
      String(body?.email ?? ""),
      String(body?.password ?? ""),
    );
    return this.authResponse(user);
  }

  @Get("me")
  @UseGuards(AuthGuard)
  me(@Req() req: AuthedRequest) {
    return toPublicUser(req.user as User);
  }

  @Get("config")
  authConfig() {
    const dev = this.env("APP_ENV", "dev") !== "production";
    const googleEnabled = Boolean(
      this.env("GOOGLE_CLIENT_ID") && this.env("GOOGLE_CLIENT_SECRET"),
    );
    return {
      google_enabled: googleEnabled,
      dev_login_enabled: dev,
      dev_admin_email: dev ? this.env("DEV_ADMIN_EMAIL", "admin@meridian.dev") : null,
    };
  }

  @Post("dev-login")
  async devLogin() {
    if (this.env("APP_ENV", "dev") === "production") {
      throw new HttpException({ detail: "No disponible en producción" }, 404);
    }
    const user = await this.auth.ensureUser(
      this.env("DEV_ADMIN_EMAIL", "admin@meridian.dev"),
      this.env("DEV_ADMIN_NAME", "Admin"),
      this.env("DEV_ADMIN_PASSWORD", "admin123"),
      "admin",
    );
    return this.authResponse(user);
  }

  @Get("google")
  googleLogin(@Res() res: Response) {
    const clientId = this.env("GOOGLE_CLIENT_ID");
    const clientSecret = this.env("GOOGLE_CLIENT_SECRET");
    if (!clientId || !clientSecret) {
      throw new HttpException({ detail: "Google OAuth no configurado" }, 503);
    }
    const state = randomBytes(24).toString("base64url");
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.env(
        "GOOGLE_REDIRECT_URI",
        "http://localhost:8000/api/v1/auth/google/callback",
      ),
      response_type: "code",
      scope: "openid email profile",
      state,
      access_type: "online",
      prompt: "select_account",
    });
    res.setHeader(
      "Set-Cookie",
      `oauth_state=${state}; Max-Age=600; HttpOnly; SameSite=Lax; Path=/`,
    );
    res.redirect(
      302,
      `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    );
  }

  @Get("google/callback")
  async googleCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const frontendUrl = this.env("FRONTEND_URL", "http://localhost:3000");
    if (error) {
      res.redirect(
        302,
        `${frontendUrl}/login?error=${encodeURIComponent(error)}`,
      );
      return;
    }
    if (!code) {
      throw new HttpException({ detail: "falta code" }, 400);
    }
    const cookieHeader = req.headers.cookie ?? "";
    let oauthState: string | undefined;
    for (const part of cookieHeader.split(";")) {
      const i = part.indexOf("=");
      if (i < 0) continue;
      if (part.slice(0, i).trim() === "oauth_state") {
        oauthState = decodeURIComponent(part.slice(i + 1).trim());
      }
    }
    if (!oauthState || !state || oauthState !== state) {
      throw new HttpException({ detail: "state inválido" }, 400);
    }

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.env("GOOGLE_CLIENT_ID"),
        client_secret: this.env("GOOGLE_CLIENT_SECRET"),
        redirect_uri: this.env(
          "GOOGLE_REDIRECT_URI",
          "http://localhost:8000/api/v1/auth/google/callback",
        ),
        grant_type: "authorization_code",
      }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!tokenRes.ok) {
      throw new HttpException({ detail: "No se pudo autenticar con Google" }, 400);
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    const accessToken = tokenJson.access_token;
    if (!accessToken) {
      throw new HttpException({ detail: "Google no devolvió access_token" }, 400);
    }

    const infoRes = await fetch(
      "https://www.googleapis.com/oauth2/v3/userinfo",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!infoRes.ok) {
      throw new HttpException({ detail: "No se pudo leer el perfil de Google" }, 400);
    }
    const info = (await infoRes.json()) as {
      email?: string;
      sub?: string;
      name?: string;
      picture?: string;
    };
    if (!info.email || !info.sub) {
      throw new HttpException({ detail: "Perfil de Google incompleto" }, 400);
    }

    const user = await this.auth.getOrCreateGoogleUser(
      info.sub,
      info.email,
      info.name,
      info.picture,
    );
    const token = this.issueToken(user);
    res.setHeader(
      "Set-Cookie",
      "oauth_state=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/",
    );
    res.redirect(
      302,
      `${frontendUrl}/auth/callback?token=${encodeURIComponent(token)}`,
    );
  }
}
