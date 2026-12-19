import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  Module,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ApiTags } from "@nestjs/swagger";
import bcrypt from "bcryptjs";
import { Keypair } from "@stellar/stellar-sdk";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import {
  WalletChallengeSchema,
  WalletVerifySchema,
  LoginSchema,
  RegisterSchema,
  type LoginInput,
  type RegisterInput,
  type WalletVerifyInput,
} from "@wpay/types";
import { buildWalletAuthMessage } from "@wpay/shared";
import { Prisma } from "@wpay/database";
import { APP_CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../prisma.service";
import { AuditService } from "../audit.service";
import { LoginThrottle } from "../login-throttle";
import {
  CurrentUser,
  Public,
  ZodPipe,
  type AuthUser,
} from "../common";
import { ApiRoute } from "../openapi";

const NONCE_TTL_MS = 10 * 60 * 1000;
export const REFRESH_COOKIE = "wpay_refresh";
export const CSRF_COOKIE = "wpay_csrf";
export const CSRF_HEADER = "x-csrf-token";

type SessionUser = {
  id: string;
  email: string;
  role: string;
  stellarAddress: string | null;
  displayName: string | null;
};

/** Response body returned to browsers. The refresh token never appears here. */
export interface AuthSession {
  accessToken: string;
  expiresIn: number;
  refreshExpiresIn: number;
  csrfToken: string;
  user: SessionUser;
}

interface IssuedSession extends Omit<AuthSession, "csrfToken"> {
  refreshToken: string;
}

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.cookie;
  if (!header) return undefined;
  for (const entry of header.split(";")) {
    const separator = entry.indexOf("=");
    if (separator === -1) continue;
    if (entry.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(entry.slice(separator + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function csrfMatches(cookieValue: string | undefined, headerValue: string | undefined): boolean {
  if (!cookieValue || !headerValue) return false;
  const left = Buffer.from(cookieValue);
  const right = Buffer.from(headerValue);
  return left.length === right.length && timingSafeEqual(left, right);
}

function parseDurationSeconds(value: string, fallback: number): number {
  const match = /^(\d+)([smhd])?$/.exec(value.trim());
  if (!match) return fallback;
  const amount = Number(match[1]);
  if (match[2] === "d") return amount * 86_400;
  if (match[2] === "h") return amount * 3_600;
  if (match[2] === "m") return amount * 60;
  return amount;
}

/**
 * Bounded grace window (ms) for concurrent refresh requests presenting the
 * just-rotated token of the latest generation (#119). Within this window, a
 * duplicate request is rejected without revoking the winning successor's
 * family; outside this window (or if the successor was already rotated/revoked),
 * replay is treated as token theft and revokes the entire family.
 */
export const REFRESH_ROTATION_GRACE_MS = 10_000;

export type RefreshReuseDecision =
  | { action: "concurrent_duplicate" }
  | { action: "reuse_detected" };

export function classifyRotatedRefreshToken(
  record: {
    revokedAt: Date | null;
    rotatedAt?: Date | null;
    replacedByHash: string | null;
  },
  successor: {
    revokedAt: Date | null;
    expiresAt: Date;
    replacedByHash: string | null;
  } | null,
  now: Date,
  graceMs = REFRESH_ROTATION_GRACE_MS,
): RefreshReuseDecision {
  const rotatedAt = record.rotatedAt ?? record.revokedAt;
  if (
    record.replacedByHash &&
    rotatedAt &&
    now.getTime() - rotatedAt.getTime() <= graceMs &&
    successor &&
    successor.revokedAt === null &&
    successor.replacedByHash === null &&
    successor.expiresAt.getTime() > now.getTime()
  ) {
    return { action: "concurrent_duplicate" };
  }
  return { action: "reuse_detected" };
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class AuthService {
  private readonly throttle: LoginThrottle;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {
    this.throttle = new LoginThrottle(this.config.env);
  }

  /** Never pass passwords, tokens, nonces or signatures as metadata. */
  private securityEvent(
    action: string,
    user: { id: string; stellarAddress?: string | null } | null,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    const actor = user ? { id: user.id, stellarAddress: user.stellarAddress ?? null } : null;
    return this.audit.record(actor, action, "user", user?.id ?? null, metadata);
  }

  private async accessToken(user: SessionUser): Promise<{ accessToken: string; expiresIn: number }> {
    const expiresIn = parseDurationSeconds(this.config.env.JWT_EXPIRES_IN, 3_600);
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, email: user.email, role: user.role, address: user.stellarAddress },
      { expiresIn },
    );
    return { accessToken, expiresIn };
  }

  private refreshExpiry(): { expiresAt: Date; refreshExpiresIn: number } {
    const refreshExpiresIn = this.config.env.JWT_REFRESH_TTL_DAYS * 86_400;
    return { expiresAt: new Date(Date.now() + refreshExpiresIn * 1_000), refreshExpiresIn };
  }

  private async session(user: SessionUser): Promise<IssuedSession> {
    const access = await this.accessToken(user);
    const refreshToken = randomBytes(48).toString("base64url");
    const { expiresAt, refreshExpiresIn } = this.refreshExpiry();
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(refreshToken),
        familyId: randomBytes(16).toString("hex"),
        expiresAt,
      },
    });
    return {
      ...access,
      refreshToken,
      refreshExpiresIn,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        stellarAddress: user.stellarAddress,
        displayName: user.displayName,
      },
    };
  }

  async register(input: RegisterInput): Promise<IssuedSession> {
    const email = input.email.toLowerCase();
    if (email.endsWith("@wpay.local")) {
      // Wallet sign-in owns this synthetic domain; allowing registration would
      // let anyone pre-empt another wallet's account.
      throw new UnauthorizedException("email domain is reserved");
    }
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new UnauthorizedException("email already registered");
    const passwordHash = await bcrypt.hash(input.password, 12);
    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        displayName: input.displayName ?? null,
        role: "USER",
      },
    });
    await this.securityEvent("auth.register", user);
    return this.session(user);
  }

  async login(input: LoginInput): Promise<IssuedSession> {
    const email = input.email.toLowerCase();
    const throttle = await this.throttle.record(email);
    if (throttle.locked) {
      await this.securityEvent("auth.login.locked", null, {
        retryAfter: throttle.retryAfterSeconds,
      });
      throw new HttpException(
        {
          statusCode: 429,
          code: "ACCOUNT_LOCKED",
          message: "too many failed sign-in attempts; try again later",
          retryAfter: throttle.retryAfterSeconds,
        },
        429,
      );
    }
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Compare against a dummy hash when the user is missing so timing does not
    // reveal whether an email exists.
    const hash = user?.passwordHash ?? "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin";
    const valid = await bcrypt.compare(input.password, hash);
    if (!user || !valid) {
      await this.securityEvent("auth.login.failure", user, {
        reason: user ? "bad_password" : "unknown_account",
      });
      throw new UnauthorizedException("invalid email or password");
    }
    await this.throttle.reset(email);
    await this.securityEvent("auth.login.success", user);
    return this.session(user);
  }

  /**
   * Rotates a refresh token. Only the hash is stored, and rotation is
   * serialized per token family (#119) so concurrent legitimate refreshes do not
   * falsely revoke the winning successor's family. Stale replay outside the
   * bounded grace window (or after logout/further rotation) still revokes the
   * entire token family.
   */
  async refresh(refreshToken: string): Promise<IssuedSession> {
    const tokenHash = hashToken(refreshToken);
    const initial = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (!initial) throw new UnauthorizedException("invalid refresh token");

    const nextToken = randomBytes(48).toString("base64url");
    const nextHash = hashToken(nextToken);
    const { expiresAt } = this.refreshExpiry();

    type TxResult =
      | { status: "rotated"; user: typeof initial.user }
      | { status: "expired" }
      | { status: "concurrent_duplicate" }
      | { status: "reuse_detected"; user: typeof initial.user; familyId: string };

    const outcome = await this.prisma.$transaction(async (tx): Promise<TxResult> => {
      // Serialize concurrent refreshes for the same token family in PostgreSQL.
      if (typeof (tx as { $executeRaw?: unknown }).$executeRaw === "function") {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${initial.familyId}))`;
      }

      const now = new Date();
      const current = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });
      if (!current) return { status: "reuse_detected", user: initial.user, familyId: initial.familyId };

      if (current.revokedAt) {
        const successor = current.replacedByHash
          ? await tx.refreshToken.findUnique({
              where: { tokenHash: current.replacedByHash },
              select: { revokedAt: true, expiresAt: true, replacedByHash: true },
            })
          : null;
        const decision = classifyRotatedRefreshToken(current, successor, now);
        if (decision.action === "concurrent_duplicate") {
          return { status: "concurrent_duplicate" };
        }
        await tx.refreshToken.updateMany({
          where: { familyId: current.familyId, revokedAt: null },
          data: { revokedAt: now },
        });
        return { status: "reuse_detected", user: current.user, familyId: current.familyId };
      }

      if (current.expiresAt.getTime() <= now.getTime()) {
        return { status: "expired" };
      }

      const claimed = await tx.refreshToken.updateMany({
        where: { id: current.id, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now, rotatedAt: now, replacedByHash: nextHash },
      });
      if (claimed.count === 0) {
        return { status: "concurrent_duplicate" };
      }

      await tx.refreshToken.create({
        data: {
          userId: current.userId,
          tokenHash: nextHash,
          familyId: current.familyId,
          expiresAt,
        },
      });
      return { status: "rotated", user: current.user };
    });

    if (outcome.status === "expired") {
      throw new UnauthorizedException("refresh token expired");
    }
    if (outcome.status === "concurrent_duplicate") {
      throw new UnauthorizedException("refresh token already rotated");
    }
    if (outcome.status === "reuse_detected") {
      await this.securityEvent("auth.refresh.reuse_detected", outcome.user);
      throw new UnauthorizedException("refresh token reuse detected");
    }

    const access = await this.accessToken(outcome.user);
    return {
      ...access,
      refreshToken: nextToken,
      refreshExpiresIn: this.config.env.JWT_REFRESH_TTL_DAYS * 86_400,
      user: {
        id: outcome.user.id,
        email: outcome.user.email,
        role: outcome.user.role,
        stellarAddress: outcome.user.stellarAddress,
        displayName: outcome.user.displayName,
      },
    };
  }

  /** Revoking an opaque token is idempotent; ownership is proven by the token. */
  async logout(refreshToken: string | undefined): Promise<{ revoked: true }> {
    if (refreshToken) {
      const tokenHash = hashToken(refreshToken);
      const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
      const { count } = await this.prisma.refreshToken.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (record && count > 0) await this.securityEvent("auth.logout", { id: record.userId });
    }
    return { revoked: true };
  }

  async logoutAll(userId: string): Promise<{ revoked: true }> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.securityEvent("auth.logout_all", { id: userId });
    return { revoked: true };
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async challenge(address: string): Promise<{ nonce: string; message: string; expiresAt: string }> {
    const nonce = randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + NONCE_TTL_MS);
    const record = await this.prisma.walletNonce.create({
      data: { address, nonce, expiresAt },
    });
    return {
      nonce,
      message: this.message(address, nonce, record.createdAt.toISOString()),
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verifyWallet(input: WalletVerifyInput): Promise<IssuedSession> {
    const record = await this.prisma.walletNonce.findUnique({ where: { nonce: input.nonce } });
    const rejected = async (reason: string): Promise<never> => {
      await this.securityEvent("auth.wallet.failure", null, { reason, address: input.address });
      throw new UnauthorizedException(reason);
    };
    if (!record || record.address !== input.address) {
      return rejected("unknown wallet challenge");
    }
    if (record.usedAt) return rejected("challenge already used");
    if (record.expiresAt.getTime() <= Date.now()) return rejected("challenge expired");

    const message = this.message(input.address, record.nonce, record.createdAt.toISOString());
    let valid = false;
    try {
      const keypair = Keypair.fromPublicKey(input.address);
      const signature = Buffer.from(input.signature, "base64");
      const raw = Buffer.from(message, "utf8");
      // Freighter signs messages per SEP-53 (SHA-256 of a prefixed message).
      // Accept both forms so browser wallets and CLI keypairs can authenticate.
      const sep53 = createHash("sha256")
        .update(Buffer.concat([Buffer.from("Stellar Signed Message:\n", "utf8"), raw]))
        .digest();
      valid = keypair.verify(raw, signature) || keypair.verify(sep53, signature);
    } catch {
      valid = false;
    }
    if (!valid) return rejected("invalid wallet signature");

    await this.prisma.walletNonce.update({
      where: { id: record.id },
      data: { usedAt: new Date() },
    });

    const existing = await this.prisma.user.findUnique({
      where: { stellarAddress: input.address },
    });
    let user = existing;
    if (!user) {
      try {
        user = await this.prisma.user.create({
          data: {
            email: `wallet_${input.address.slice(0, 16)}@wpay.local`,
            passwordHash: await bcrypt.hash(randomBytes(24).toString("hex"), 10),
            stellarAddress: input.address,
            role: "USER",
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          // A concurrent first login may have created the wallet account.
          user = await this.prisma.user.findUnique({
            where: { stellarAddress: input.address },
          });
          if (user) {
            // fall through to the session below
          } else {
            throw new UnauthorizedException("wallet identity is unavailable; try again");
          }
        } else {
          throw error;
        }
      }
    }
    if (this.config.adminAddresses.includes(input.address) && user.role !== "ADMIN") {
      await this.prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
      user.role = "ADMIN";
      await this.securityEvent("auth.admin_promoted", user, { source: "ADMIN_ADDRESSES" });
    }
    await this.securityEvent("auth.wallet.success", user);
    return this.session(user);
  }

  private message(address: string, nonce: string, issuedAt: string): string {
    const domain = new URL(this.config.env.API_PUBLIC_URL).host;
    return buildWalletAuthMessage({ domain, address, nonce, issuedAt });
  }
}

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private newCsrfToken(): string {
    return randomBytes(32).toString("base64url");
  }

  /**
   * Tabs share the cookie but each keeps its own copy of the token, so restore
   * and refresh keep the current value. Signing in still issues a new one.
   */
  private currentCsrfToken(request: Request): string {
    const existing = readCookie(request, CSRF_COOKIE);
    return existing && /^[A-Za-z0-9_-]{43}$/.test(existing) ? existing : this.newCsrfToken();
  }

  private refreshCookie(maxAgeMs: number) {
    return {
      httpOnly: true,
      secure: this.config.cookies.secure,
      sameSite: this.config.cookies.sameSite,
      domain: this.config.cookies.domain,
      path: "/v1/auth",
      maxAge: maxAgeMs,
    };
  }

  private csrfCookie(maxAgeMs: number) {
    return {
      httpOnly: true,
      secure: this.config.cookies.secure,
      sameSite: this.config.cookies.sameSite,
      domain: this.config.cookies.domain,
      path: "/",
      maxAge: maxAgeMs,
    };
  }

  private writeSession(response: Response, issued: IssuedSession, csrfToken: string): AuthSession {
    const { refreshToken, ...session } = issued;
    const maxAgeMs = issued.refreshExpiresIn * 1_000;
    response.cookie(REFRESH_COOKIE, refreshToken, this.refreshCookie(maxAgeMs));
    response.cookie(CSRF_COOKIE, csrfToken, this.csrfCookie(maxAgeMs));
    return { ...session, csrfToken };
  }

  private clearSession(response: Response): void {
    response.clearCookie(REFRESH_COOKIE, this.refreshCookie(0));
    response.clearCookie(CSRF_COOKIE, this.csrfCookie(0));
  }

  private assertCsrf(request: Request, provided: string | undefined): void {
    if (!csrfMatches(readCookie(request, CSRF_COOKIE), provided)) {
      throw new ForbiddenException("invalid csrf token");
    }
  }

  @ApiRoute({"summary":"Register a user account","description":"Creates an account, starts a refresh session via the httpOnly wpay_refresh cookie, sets wpay_csrf, and returns the access token plus CSRF token.","public":true,"body":"RegisterInput","status":201,"response":"AuthSession","errors":[409]})
  @Public()
  @Post("register")
  async register(
    @Body(new ZodPipe(RegisterSchema)) input: RegisterInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthSession> {
    return this.writeSession(response, await this.auth.register(input), this.newCsrfToken());
  }

  @ApiRoute({"summary":"Sign in with email and password","description":"Sets the refresh and CSRF cookies and returns an access token.","public":true,"body":"LoginInput","status":201,"response":"AuthSession","errors":[409]})
  @Public()
  @Post("login")
  async login(
    @Body(new ZodPipe(LoginSchema)) input: LoginInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthSession> {
    return this.writeSession(response, await this.auth.login(input), this.newCsrfToken());
  }

  @ApiRoute({"summary":"Issue or reuse a CSRF token","description":"Returns the current CSRF token and ensures the wpay_csrf cookie is present.","public":true,"status":200,"response":"CsrfTokenResponse"})
  @Public()
  @Get("csrf")
  csrf(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): { csrfToken: string } {
    const csrfToken = this.currentCsrfToken(request);
    const maxAgeMs = this.config.env.JWT_REFRESH_TTL_DAYS * 86_400_000;
    response.cookie(CSRF_COOKIE, csrfToken, this.csrfCookie(maxAgeMs));
    return { csrfToken };
  }

  @ApiRoute({"summary":"Rotate the refresh session","description":"Requires the httpOnly wpay_refresh cookie and the current x-csrf-token header matching the wpay_csrf cookie. Rotates cookies and returns a new access session.","public":true,"status":200,"response":"AuthSession","headers":[{"name":"x-csrf-token","required":true,"description":"CSRF token matching the wpay_csrf cookie"},{"name":"cookie","description":"Must include the wpay_refresh cookie"}],"errors":[401,403]})
  @Public()
  @HttpCode(200)
  @Post("refresh")
  async refresh(
    @Req() request: Request,
    @Headers(CSRF_HEADER) csrf: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthSession> {
    const refreshToken = readCookie(request, REFRESH_COOKIE);
    if (!refreshToken) throw new UnauthorizedException("no refresh session");
    this.assertCsrf(request, csrf);
    return this.writeSession(
      response,
      await this.auth.refresh(refreshToken),
      this.currentCsrfToken(request),
    );
  }

  @ApiRoute({"summary":"Revoke the current refresh session","description":"Requires the httpOnly wpay_refresh cookie when present and x-csrf-token matching the wpay_csrf cookie. Clears session cookies.","public":true,"status":200,"response":"RevokedResponse","headers":[{"name":"x-csrf-token","required":true,"description":"CSRF token matching the wpay_csrf cookie"},{"name":"cookie","description":"Must include the wpay_refresh cookie when revoking a session"}],"errors":[403]})
  @Public()
  @HttpCode(200)
  @Post("logout")
  async logout(
    @Req() request: Request,
    @Headers(CSRF_HEADER) csrf: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ revoked: true }> {
    const refreshToken = readCookie(request, REFRESH_COOKIE);
    if (refreshToken) this.assertCsrf(request, csrf);
    const result = await this.auth.logout(refreshToken);
    this.clearSession(response);
    return result;
  }

  @ApiRoute({"summary":"Revoke every refresh session for the user","description":"Clears the current session cookies and revokes all refresh sessions for the authenticated account.","status":200,"response":"RevokedResponse"})
  @HttpCode(200)
  @Post("logout-all")
  async logoutAll(
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ revoked: true }> {
    const result = await this.auth.logoutAll(user.id);
    this.clearSession(response);
    return result;
  }

  @ApiRoute({"summary":"Request a wallet sign-in nonce","description":"Returns a domain-bound message and nonce to sign with a Stellar wallet.","public":true,"body":"WalletChallengeInput","status":201,"response":"WalletChallengeResponse"})
  @Public()
  @Post("wallet/challenge")
  challenge(
    @Body(new ZodPipe(WalletChallengeSchema)) input: { address: string },
  ): Promise<{ nonce: string; message: string; expiresAt: string }> {
    return this.auth.challenge(input.address);
  }

  @ApiRoute({"summary":"Verify a signed wallet challenge","description":"Verifies the signature, links the Stellar address, sets refresh/CSRF cookies, and returns an access session.","public":true,"body":"WalletVerifyInput","status":201,"response":"AuthSession","errors":[401,409]})
  @Public()
  @Post("wallet/verify")
  async verify(
    @Body(new ZodPipe(WalletVerifySchema)) input: WalletVerifyInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthSession> {
    return this.writeSession(response, await this.auth.verifyWallet(input), this.newCsrfToken());
  }

  @ApiRoute({"summary":"Return the authenticated caller","status":200,"response":"AuthUser"})
  @Get("me")
  me(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }
}

@Module({ controllers: [AuthController], providers: [AuthService] })
export class AuthModule {}
