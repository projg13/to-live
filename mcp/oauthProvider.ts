import crypto from 'node:crypto'
import type { Request, Response } from 'express'
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js'
import {
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'

const ACCESS_TTL_SECONDS = 60 * 60 // 1 hour
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60 // 30 days
const AUTH_CODE_TTL_SECONDS = 5 * 60 // 5 minutes
const PENDING_AUTH_TTL_SECONDS = 10 * 60 // 10 minutes
const DEFAULT_SCOPE = 'to-live:rw'

export interface StatelessOAuthConfig {
  authSecret: string
  passcode: string
  expectedResourceUrl: string
  staticClient?: {
    clientId: string
    clientSecret?: string
    redirectUris: string[]
    clientName?: string
  }
}

interface RegisteredClientPayload {
  r: string[] // redirect_uris
  m?: string // token_endpoint_auth_method
  n?: string // client_name
  s?: string // scope
  iat: number
}

interface PendingAuthPayload {
  clientId: string
  clientName: string
  redirectUri: string
  codeChallenge: string
  state?: string
  scopes: string[]
  resource?: string
  exp: number
}

interface AuthCodePayload {
  jti: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  scopes: string[]
  resource?: string
  exp: number
}

interface TokenPayload {
  jti: string
  typ: 'access' | 'refresh'
  sub: string
  clientId: string
  scopes: string[]
  resource?: string
  exp: number
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest()
}

export function timingSafeSecretEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b))
}

function hmacSignBase64Url(secret: string, input: string): string {
  return crypto.createHmac('sha256', secret).update(input, 'utf8').digest('base64url')
}

function signToken(secret: string, prefix: string, payload: unknown): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = hmacSignBase64Url(secret, `${prefix}.${encoded}`)
  return `${prefix}.${encoded}.${sig}`
}

function verifyToken<T>(secret: string, prefix: string, token: string): T | null {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== prefix) return null
  const [, encoded, sig] = parts
  const expectedSig = hmacSignBase64Url(secret, `${prefix}.${encoded}`)
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expectedSig, 'utf8')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T
    return parsed
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function setHtmlSecurityHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none';"
  )
}

function renderConsentPage(params: {
  clientName: string
  scopes: string[]
  pendingToken: string
  errorMessage?: string
}): string {
  const safeClientName = escapeHtml(params.clientName)
  const safeScopes = escapeHtml(params.scopes.join(', ') || DEFAULT_SCOPE)
  const safePending = escapeHtml(params.pendingToken)
  const errorBlock = params.errorMessage
    ? `<div class="error">${escapeHtml(params.errorMessage)}</div>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize to_live MCP</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0b0f19; color: #e2e8f0; font-family: system-ui, -apple-system, sans-serif; padding: 16px; }
    .card { width: 100%; max-width: 400px; background: #111827; border: 1px solid #1e293b; border-radius: 18px; padding: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 8px; font-size: 18px; color: #22d3ee; }
    p { margin: 0 0 16px; font-size: 13px; color: #94a3b8; line-height: 1.5; }
    .meta { background: #0b0f19; border: 1px solid #1e293b; border-radius: 12px; padding: 12px; margin-bottom: 16px; font-size: 12px; }
    .meta div { margin: 4px 0; }
    .label { color: #64748b; text-transform: uppercase; font-size: 10px; font-weight: 700; letter-spacing: 0.05em; }
    label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 6px; color: #cbd5e1; }
    input[type="password"] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid #334155; background: #0b0f19; color: #f8fafc; font-size: 14px; margin-bottom: 14px; }
    button { width: 100%; padding: 11px 16px; border: 0; border-radius: 10px; background: #06b6d4; color: #020617; font-weight: 700; font-size: 14px; cursor: pointer; }
    button:hover { background: #22d3ee; }
    .error { background: rgba(159, 18, 57, 0.25); border: 1px solid rgba(244, 63, 94, 0.4); color: #fda4af; border-radius: 10px; padding: 10px 12px; font-size: 12px; margin-bottom: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Connect to_live MCP</h1>
    <p>Enter your server passphrase to authorize access to your schedule, routines, blocks, and tasks.</p>
    <div class="meta">
      <div><span class="label">Application</span><br />${safeClientName}</div>
      <div><span class="label">Requested Access</span><br />${safeScopes}</div>
    </div>
    ${errorBlock}
    <form method="post" action="/authorize/approve">
      <input type="hidden" name="pendingAuth" value="${safePending}" />
      <label for="passcode">Passphrase</label>
      <input id="passcode" name="passcode" type="password" autocomplete="current-password" required autofocus />
      <button type="submit">Authorize Access</button>
    </form>
  </div>
</body>
</html>`
}

function isAllowedRedirectUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri)
    if (parsed.protocol === 'https:') return true
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export function createStatelessOAuthProvider(config: StatelessOAuthConfig): {
  provider: OAuthServerProvider
  handleAuthorizeApprove: (req: Request, res: Response) => Promise<void>
} {
  if (!config.authSecret || config.authSecret.length < 16) {
    throw new Error('TO_LIVE_AUTH_SECRET must be at least 16 characters')
  }
  if (!config.passcode) {
    throw new Error('TO_LIVE_PASSCODE must be configured')
  }

  const usedCodes = new Set<string>()
  const revokedTokenDigests = new Set<string>()

  const clientsStore: OAuthRegisteredClientsStore = {
    async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
      if (config.staticClient && clientId === config.staticClient.clientId) {
        return {
          client_id: config.staticClient.clientId,
          client_secret: config.staticClient.clientSecret,
          redirect_uris: config.staticClient.redirectUris,
          client_name: config.staticClient.clientName ?? 'Static Client',
          token_endpoint_auth_method: config.staticClient.clientSecret
            ? 'client_secret_post'
            : 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        }
      }

      const payload = verifyToken<RegisteredClientPayload>(config.authSecret, 'c1', clientId)
      if (!payload || !Array.isArray(payload.r) || payload.r.length === 0) return undefined
      const authMethod = payload.m ?? 'client_secret_post'
      const isPublic = authMethod === 'none'
      const clientSecret = isPublic
        ? undefined
        : hmacSignBase64Url(config.authSecret, `cs:${clientId}`)

      return {
        client_id: clientId,
        client_id_issued_at: payload.iat,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
        redirect_uris: payload.r,
        token_endpoint_auth_method: authMethod,
        ...(payload.n ? { client_name: payload.n } : {}),
        ...(payload.s ? { scope: payload.s } : {}),
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }
    },

    async registerClient(
      clientMetadata: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>
    ): Promise<OAuthClientInformationFull> {
      if (!clientMetadata.redirect_uris.every(isAllowedRedirectUri)) {
        throw new Error('All redirect_uris must use HTTPS (or http://localhost for local dev)')
      }

      const iat = Math.floor(Date.now() / 1000)
      const authMethod = clientMetadata.token_endpoint_auth_method ?? 'client_secret_post'
      const payload: RegisteredClientPayload = {
        r: clientMetadata.redirect_uris,
        m: authMethod,
        ...(clientMetadata.client_name ? { n: clientMetadata.client_name } : {}),
        ...(clientMetadata.scope ? { s: clientMetadata.scope } : {}),
        iat,
      }
      const clientId = signToken(config.authSecret, 'c1', payload)
      const isPublic = authMethod === 'none'
      const clientSecret = isPublic
        ? undefined
        : hmacSignBase64Url(config.authSecret, `cs:${clientId}`)

      return {
        ...clientMetadata,
        client_id: clientId,
        client_id_issued_at: iat,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      }
    },
  }

  const issueTokens = (params: {
    clientId: string
    scopes: string[]
    resource?: string
  }): OAuthTokens => {
    const nowSec = Math.floor(Date.now() / 1000)
    const accessPayload: TokenPayload = {
      jti: crypto.randomUUID(),
      typ: 'access',
      sub: 'owner',
      clientId: params.clientId,
      scopes: params.scopes,
      resource: params.resource ?? config.expectedResourceUrl,
      exp: nowSec + ACCESS_TTL_SECONDS,
    }
    const refreshPayload: TokenPayload = {
      jti: crypto.randomUUID(),
      typ: 'refresh',
      sub: 'owner',
      clientId: params.clientId,
      scopes: params.scopes,
      resource: params.resource ?? config.expectedResourceUrl,
      exp: nowSec + REFRESH_TTL_SECONDS,
    }
    return {
      access_token: signToken(config.authSecret, 'at1', accessPayload),
      refresh_token: signToken(config.authSecret, 'rt1', refreshPayload),
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_SECONDS,
      scope: params.scopes.join(' '),
    }
  }

  const provider: OAuthServerProvider = {
    get clientsStore() {
      return clientsStore
    },

    async authorize(
      client: OAuthClientInformationFull,
      params: AuthorizationParams,
      res: Response
    ): Promise<void> {
      const scopes = params.scopes && params.scopes.length > 0 ? params.scopes : [DEFAULT_SCOPE]
      const pendingPayload: PendingAuthPayload = {
        clientId: client.client_id,
        clientName: client.client_name ?? 'External MCP Client',
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state,
        scopes,
        resource: params.resource?.href,
        exp: Math.floor(Date.now() / 1000) + PENDING_AUTH_TTL_SECONDS,
      }
      const pendingToken = signToken(config.authSecret, 'pa1', pendingPayload)
      setHtmlSecurityHeaders(res)
      res.status(200).type('html').send(
        renderConsentPage({
          clientName: pendingPayload.clientName,
          scopes,
          pendingToken,
        })
      )
    },

    async challengeForAuthorizationCode(
      client: OAuthClientInformationFull,
      authorizationCode: string
    ): Promise<string> {
      const payload = verifyToken<AuthCodePayload>(config.authSecret, 'ac1', authorizationCode)
      const nowSec = Math.floor(Date.now() / 1000)
      if (
        !payload ||
        payload.clientId !== client.client_id ||
        payload.exp < nowSec ||
        usedCodes.has(payload.jti)
      ) {
        throw new InvalidGrantError('Invalid or expired authorization code')
      }
      return payload.codeChallenge
    },

    async exchangeAuthorizationCode(
      client: OAuthClientInformationFull,
      authorizationCode: string,
      _codeVerifier?: string,
      redirectUri?: string,
      resource?: URL
    ): Promise<OAuthTokens> {
      const payload = verifyToken<AuthCodePayload>(config.authSecret, 'ac1', authorizationCode)
      const nowSec = Math.floor(Date.now() / 1000)
      if (
        !payload ||
        payload.clientId !== client.client_id ||
        payload.exp < nowSec ||
        usedCodes.has(payload.jti)
      ) {
        throw new InvalidGrantError('Invalid or expired authorization code')
      }
      if (redirectUri && redirectUri !== payload.redirectUri) {
        throw new InvalidGrantError('redirect_uri mismatch')
      }

      usedCodes.add(payload.jti)
      return issueTokens({
        clientId: client.client_id,
        scopes: payload.scopes,
        resource: resource?.href ?? payload.resource ?? config.expectedResourceUrl,
      })
    },

    async exchangeRefreshToken(
      client: OAuthClientInformationFull,
      refreshToken: string,
      scopes?: string[],
      resource?: URL
    ): Promise<OAuthTokens> {
      const digest = sha256(refreshToken).toString('hex')
      const payload = verifyToken<TokenPayload>(config.authSecret, 'rt1', refreshToken)
      const nowSec = Math.floor(Date.now() / 1000)
      if (
        !payload ||
        payload.typ !== 'refresh' ||
        payload.clientId !== client.client_id ||
        payload.exp < nowSec ||
        revokedTokenDigests.has(digest)
      ) {
        throw new InvalidGrantError('Invalid or expired refresh token')
      }

      const nextScopes = scopes && scopes.length > 0 ? scopes : payload.scopes
      return issueTokens({
        clientId: client.client_id,
        scopes: nextScopes,
        resource: resource?.href ?? payload.resource ?? config.expectedResourceUrl,
      })
    },

    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const digest = sha256(token).toString('hex')
      const payload = verifyToken<TokenPayload>(config.authSecret, 'at1', token)
      const nowSec = Math.floor(Date.now() / 1000)
      if (
        !payload ||
        payload.typ !== 'access' ||
        payload.exp < nowSec ||
        revokedTokenDigests.has(digest)
      ) {
        throw new InvalidTokenError('Invalid or expired access token')
      }

      return {
        token,
        clientId: payload.clientId,
        scopes: payload.scopes,
        expiresAt: payload.exp,
        ...(payload.resource ? { resource: new URL(payload.resource) } : {}),
      }
    },

    async revokeToken(
      client: OAuthClientInformationFull,
      request: OAuthTokenRevocationRequest
    ): Promise<void> {
      const access = verifyToken<TokenPayload>(config.authSecret, 'at1', request.token)
      const refresh = verifyToken<TokenPayload>(config.authSecret, 'rt1', request.token)
      const matched = access ?? refresh
      if (matched && matched.clientId === client.client_id) {
        revokedTokenDigests.add(sha256(request.token).toString('hex'))
      }
    },
  }

  const handleAuthorizeApprove = async (req: Request, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as { pendingAuth?: unknown; passcode?: unknown }
    const pendingToken = typeof body.pendingAuth === 'string' ? body.pendingAuth : ''
    const submittedPasscode = typeof body.passcode === 'string' ? body.passcode : ''

    const pending = verifyToken<PendingAuthPayload>(config.authSecret, 'pa1', pendingToken)
    const nowSec = Math.floor(Date.now() / 1000)
    if (!pending || pending.exp < nowSec) {
      setHtmlSecurityHeaders(res)
      res.status(400).type('text/plain').send('Authorization session expired. Please retry from Gemini.')
      return
    }

    const client = await clientsStore.getClient(pending.clientId)
    if (!client || !client.redirect_uris.includes(pending.redirectUri)) {
      setHtmlSecurityHeaders(res)
      res.status(400).type('text/plain').send('Client registration is no longer valid.')
      return
    }

    if (!timingSafeSecretEqual(submittedPasscode, config.passcode)) {
      setHtmlSecurityHeaders(res)
      res.status(401).type('html').send(
        renderConsentPage({
          clientName: pending.clientName,
          scopes: pending.scopes,
          pendingToken,
          errorMessage: 'Incorrect passphrase. Please try again.',
        })
      )
      return
    }

    const authCodePayload: AuthCodePayload = {
      jti: crypto.randomUUID(),
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scopes: pending.scopes,
      resource: pending.resource,
      exp: nowSec + AUTH_CODE_TTL_SECONDS,
    }
    const code = signToken(config.authSecret, 'ac1', authCodePayload)

    const target = new URL(pending.redirectUri)
    target.searchParams.set('code', code)
    if (pending.state !== undefined) {
      target.searchParams.set('state', pending.state)
    }

    setHtmlSecurityHeaders(res)
    res.redirect(302, target.toString())
  }

  return { provider, handleAuthorizeApprove }
}
