import express, { type NextFunction, type Request, type Response } from 'express'
import cors from 'cors'
import { rateLimit } from 'express-rate-limit'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from '@modelcontextprotocol/sdk/server/auth/router.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { createToLiveMcpServer } from './server.ts'
import {
  applyPublicStores,
  extractPublicStores,
  getStateSyncMeta,
  loadStateEnvelope,
  resolveBackendConfig,
  saveStateEnvelope,
  type StateBackendConfig,
  withStateWriteLock,
} from './stateStore.ts'
import { createStatelessOAuthProvider, timingSafeSecretEqual } from './oauthProvider.ts'

export interface HttpServerConfig {
  host: string
  port: number
  publicUrl: string
  authSecret: string
  passcode: string
  syncToken: string
  allowedOrigins: string[]
  backendConfig: StateBackendConfig
  staticClient?: {
    clientId: string
    clientSecret?: string
    redirectUris: string[]
    clientName?: string
  }
}

const DEFAULT_ALLOWED_ORIGINS = [
  'https://projg13.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]

export function resolveHttpServerConfig(env: NodeJS.ProcessEnv = process.env): HttpServerConfig {
  const host = env.HOST?.trim() || '127.0.0.1'
  const port = Number(env.PORT || 8080)
  const publicUrl =
    env.TO_LIVE_PUBLIC_URL?.trim() ||
    (host === '127.0.0.1' || host === 'localhost' ? `http://${host}:${port}` : '')
  if (!publicUrl) {
    throw new Error('TO_LIVE_PUBLIC_URL is required when binding outside localhost')
  }

  const authSecret = env.TO_LIVE_AUTH_SECRET?.trim() || ''
  const passcode = env.TO_LIVE_PASSCODE?.trim() || ''
  const syncToken = env.TO_LIVE_SYNC_TOKEN?.trim() || passcode
  if (!authSecret || !passcode || !syncToken) {
    throw new Error(
      'TO_LIVE_AUTH_SECRET and TO_LIVE_PASSCODE (plus optional TO_LIVE_SYNC_TOKEN) must be set'
    )
  }

  const allowedOrigins = env.TO_LIVE_ALLOWED_ORIGINS?.trim()
    ? env.TO_LIVE_ALLOWED_ORIGINS.split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS

  const staticClientId = env.TO_LIVE_OAUTH_CLIENT_ID?.trim()
  const staticRedirectUris = env.TO_LIVE_OAUTH_REDIRECT_URIS?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  return {
    host,
    port,
    publicUrl: publicUrl.replace(/\/$/, ''),
    authSecret,
    passcode,
    syncToken,
    allowedOrigins,
    backendConfig: resolveBackendConfig(env),
    ...(staticClientId && staticRedirectUris && staticRedirectUris.length > 0
      ? {
          staticClient: {
            clientId: staticClientId,
            clientSecret: env.TO_LIVE_OAUTH_CLIENT_SECRET?.trim() || undefined,
            redirectUris: staticRedirectUris,
            clientName: 'Configured Static Client',
          },
        }
      : {}),
  }
}

const PutStateBodySchema = z.object({
  baseVersion: z.number().int().nonnegative().optional(),
  force: z.boolean().optional(),
  stores: z.record(z.string(), z.unknown()),
})

export function createToLiveHttpApp(config: HttpServerConfig): express.Express {
  const app = express()
  app.set('trust proxy', 1)

  const issuerUrl = new URL(config.publicUrl)
  const mcpResourceUrl = new URL('/mcp', issuerUrl)
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(mcpResourceUrl)

  const { provider, handleAuthorizeApprove } = createStatelessOAuthProvider({
    authSecret: config.authSecret,
    passcode: config.passcode,
    expectedResourceUrl: mcpResourceUrl.href,
    staticClient: config.staticClient,
  })

  // Healthcheck for Cloud Run
  app.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ ok: true })
  })

  // Consent approval submission (rate-limited against passcode guessing)
  const approveLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
  })
  app.post(
    '/authorize/approve',
    approveLimiter,
    express.urlencoded({ extended: false }),
    (req, res, next) => {
      handleAuthorizeApprove(req, res).catch(next)
    }
  )

  // Standard MCP OAuth 2.1 + DCR + PRM endpoints
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl,
      resourceServerUrl: mcpResourceUrl,
      scopesSupported: ['to-live:rw'],
      resourceName: 'to_live Schedule & Task Manager',
      clientRegistrationOptions: {
        clientIdGeneration: false,
        clientSecretExpirySeconds: 0,
      },
    })
  )

  // Compatibility alias for clients probing root protected resource metadata
  app.get('/.well-known/oauth-protected-resource', cors(), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      resource: mcpResourceUrl.href,
      authorization_servers: [issuerUrl.href],
      scopes_supported: ['to-live:rw'],
      resource_name: 'to_live Schedule & Task Manager',
    })
  })

  // MCP StreamableHTTP endpoint (stateless for Cloud Run multi-instance compatibility)
  const mcpCors = cors({
    origin: true,
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'MCP-Protocol-Version'],
    exposedHeaders: ['Mcp-Session-Id'],
  })
  const bearerAuth = requireBearerAuth({
    verifier: provider,
    requiredScopes: ['to-live:rw'],
    resourceMetadataUrl,
    expectedResource: mcpResourceUrl,
  })

  app.options('/mcp', mcpCors)
  app.all('/mcp', mcpCors, bearerAuth, express.json({ limit: '1mb' }), async (req, res) => {
    if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE') {
      res.status(405).json({ error: 'Method not allowed' })
      return
    }

    const server = createToLiveMcpServer(config.backendConfig)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    })

    res.on('close', () => {
      transport.close().catch(() => undefined)
      server.close().catch(() => undefined)
    })

    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (err) {
      console.error('MCP HTTP request failed:', err instanceof Error ? err.message : err)
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        })
      }
    }
  })

  // Shared State Sync API for the to_live React/PWA frontend
  const syncCors = cors({
    origin: (origin, callback) => {
      if (!origin || config.allowedOrigins.includes(origin)) {
        callback(null, true)
      } else {
        callback(null, false)
      }
    },
    methods: ['GET', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })

  const syncLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
  })

  const requireSyncAuth = async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization
    if (!authHeader) {
      res.status(401).json({ error: 'Missing Authorization header' })
      return
    }
    const [scheme, token] = authHeader.split(' ')
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      res.status(401).json({ error: 'Expected Bearer token' })
      return
    }

    if (timingSafeSecretEqual(token, config.syncToken)) {
      next()
      return
    }

    try {
      await provider.verifyAccessToken(token)
      next()
    } catch {
      res.status(401).json({ error: 'Invalid sync token' })
    }
  }

  app.options('/api/state', syncCors)
  app.options('/api/state/version', syncCors)

  app.get('/api/state/version', syncCors, syncLimiter, requireSyncAuth, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      const meta = await getStateSyncMeta(config.backendConfig)
      res.json(meta)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load state version' })
    }
  })

  app.get('/api/state', syncCors, syncLimiter, requireSyncAuth, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      const envelope = await loadStateEnvelope(config.backendConfig)
      res.json({
        version: envelope.version,
        updatedAt: envelope.updatedAt,
        stores: extractPublicStores(envelope),
      })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load state' })
    }
  })

  app.put(
    '/api/state',
    syncCors,
    syncLimiter,
    requireSyncAuth,
    express.json({ limit: '5mb' }),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      const parsed = PutStateBodySchema.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid state payload' })
        return
      }

      const result = await withStateWriteLock(async () => {
        const envelope = await loadStateEnvelope(config.backendConfig)
        if (
          parsed.data.baseVersion !== undefined &&
          !parsed.data.force &&
          envelope.version > 0 &&
          parsed.data.baseVersion !== envelope.version
        ) {
          return {
            status: 409 as const,
            body: {
              error: 'conflict',
              serverState: {
                version: envelope.version,
                updatedAt: envelope.updatedAt,
                stores: extractPublicStores(envelope),
              },
            },
          }
        }

        applyPublicStores(envelope, parsed.data.stores)
        const saved = await saveStateEnvelope(envelope, 'pwa sync', config.backendConfig)
        return {
          status: 200 as const,
          body: { version: saved.version, updatedAt: saved.updatedAt },
        }
      })

      res.status(result.status).json(result.body)
    }
  )

  return app
}

async function main() {
  const config = resolveHttpServerConfig()
  const app = createToLiveHttpApp(config)
  app.listen(config.port, config.host, () => {
    console.error(`to-live-mcp HTTP server listening on http://${config.host}:${config.port}`)
  })
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  main().catch((err) => {
    console.error('to-live-mcp HTTP fatal error:', err)
    process.exit(1)
  })
}
