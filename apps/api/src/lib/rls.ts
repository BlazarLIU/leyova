import type { FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { getPool } from './db.js'
import { getUserAllowedPlatforms, type AuthUser } from './guard.js'
import { tenantIdOf } from './tenant-context.js'

export interface ResolvedRlsScope {
  userId: number | null
  role: string
  userType: string
  tenantId: number
  anchorId: number | null
  canViewCost: boolean
  canViewAnchors: boolean
  allowedProjectIds: number[]
  allowedPlatforms: string[] | null // null = wildcard '*'
  /** P1：数据可见范围四档 —— self / team / org / all */
  dataScope: 'self' | 'team' | 'org' | 'all'
}

function isFastifyRequest(input: unknown): input is FastifyRequest {
  return Boolean(input && typeof input === 'object' && 'headers' in input && 'url' in input)
}

function extractUser(requestOrUser?: FastifyRequest | AuthUser | null): AuthUser | null {
  if (!requestOrUser) return null
  if (isFastifyRequest(requestOrUser)) {
    return ((requestOrUser as any).user as AuthUser | undefined) ?? null
  }
  return requestOrUser as AuthUser
}

/**
 * 解析当前用户的多租户、平台、品牌客户/项目及主播行级安全作用域。
 * Fail-closed：未登录或身份无效时返回零权限上下文。
 */
export async function resolveUserRlsScope(
  pool: Pool,
  user: AuthUser | null | undefined
): Promise<ResolvedRlsScope> {
  if (!user || !user.id) {
    return {
      userId: null,
      role: '',
      userType: '',
      tenantId: 0,
      anchorId: null,
      canViewCost: false,
      canViewAnchors: false,
      allowedProjectIds: [],
      allowedPlatforms: [],
      dataScope: 'self',
    }
  }

  const tenantId = tenantIdOf(user, 'lib.rls')
  const userType = user.userType || 'agency_staff'

  const canViewCost = ['super_admin', 'ops_director'].includes(user.role)
  const canViewAnchors = true
  const allowedProjectIds: number[] = []

  const allowedSet = await getUserAllowedPlatforms(pool, user)
  const allowedPlatforms = allowedSet === null ? null : Array.from(allowedSet)

  // P1：读 data_scope（之前这个字段完全没被使用）
  let dataScope: 'self' | 'team' | 'org' | 'all' = 'self'
  try {
    const dsRes = await pool.query<{ data_scope: string | null }>(
      `SELECT data_scope FROM public.users WHERE id = $1 LIMIT 1`,
      [user.id],
    )
    const ds = dsRes.rows[0]?.data_scope
    if (ds === 'team' || ds === 'org' || ds === 'all') dataScope = ds
  } catch {
    dataScope = 'self'
  }

  return {
    userId: user.id,
    role: user.role,
    userType,
    tenantId,
    anchorId: user.anchorId ? Number(user.anchorId) : null,
    canViewCost,
    canViewAnchors,
    allowedProjectIds,
    allowedPlatforms,
    dataScope,
  }
}

/**
 * 在 PostgreSQL 事务内降权为非超管应用角色 leyova_app 并注入行级安全上下文 GUCs，
 * 由 PostgreSQL RLS 策略强制隔离租户、平台、品牌项目及主播数据。
 */
export async function withRlsContext<T>(
  requestOrUser: FastifyRequest | AuthUser | null | undefined,
  fn: (client: PoolClient, scope: ResolvedRlsScope) => Promise<T>,
  pool: Pool = getPool()
): Promise<T> {
  const user = extractUser(requestOrUser)
  const scope = await resolveUserRlsScope(pool, user)
  const client = await pool.connect()

  await client.query('BEGIN')
  try {
    await client.query('SET LOCAL ROLE leyova_app')
    await client.query(
      `SELECT
        set_config('app.user_id', $1, true),
        set_config('app.user_role', $2, true),
        set_config('app.user_type', $3, true),
        set_config('app.tenant_id', $4, true),
        set_config('app.anchor_id', $5, true),
        set_config('app.can_view_cost', $6, true),
        set_config('app.can_view_anchors', $7, true),
        set_config('app.allowed_project_ids', $8, true),
        set_config('app.allowed_platforms', $9, true),
        set_config('app.data_scope', $10, true)`,
      [
        scope.userId ? String(scope.userId) : '',
        scope.role,
        scope.userType,
        String(scope.tenantId),
        scope.anchorId ? String(scope.anchorId) : '',
        scope.canViewCost ? 'true' : 'false',
        scope.canViewAnchors ? 'true' : 'false',
        scope.allowedProjectIds.join(','),
        scope.allowedPlatforms === null ? '*' : scope.allowedPlatforms.join(','),
        scope.dataScope,
      ]
    )

    const result = await fn(client, scope)
    await client.query('COMMIT')
    return result
  } catch (err) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // ignore rollback failure
    }
    throw err
  } finally {
    client.release()
  }
}

/**
 * 系统任务（worker/cron/工作流）使用的 RLS 上下文：super_admin 角色 + 指定租户 + 全平台。
 * 用于必须绕过用户会话、但仍需在 RLS 策略内执行的后台写入。
 */
export async function withSystemRlsContext<T>(
  tenantId: number,
  fn: (client: PoolClient) => Promise<T>,
  pool: Pool = getPool()
): Promise<T> {
  const client = await pool.connect()

  await client.query('BEGIN')
  try {
    await client.query('SET LOCAL ROLE leyova_app')
    await client.query(
      `SELECT
        set_config('app.user_id', $1, true),
        set_config('app.user_role', $2, true),
        set_config('app.user_type', $3, true),
        set_config('app.tenant_id', $4, true),
        set_config('app.anchor_id', $5, true),
        set_config('app.can_view_cost', $6, true),
        set_config('app.can_view_anchors', $7, true),
        set_config('app.allowed_project_ids', $8, true),
        set_config('app.allowed_platforms', $9, true),
        set_config('app.data_scope', $10, true)`,
      [
        '0',
        'super_admin',
        'system',
        String(tenantId),
        '',
        'false',
        'false',
        '',
        '*',
        'all',
      ]
    )

    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // ignore rollback failure
    }
    throw err
  } finally {
    client.release()
  }
}

async function applyRlsConfig(
  client: PoolClient,
  scope: ResolvedRlsScope,
  localOnly: boolean
): Promise<void> {
  await client.query(localOnly ? 'SET LOCAL ROLE leyova_app' : 'SET ROLE leyova_app')
  await client.query(
    `SELECT
      set_config('app.user_id', $1, $11),
      set_config('app.user_role', $2, $11),
      set_config('app.user_type', $3, $11),
      set_config('app.tenant_id', $4, $11),
      set_config('app.current_tenant_id', $4, $11),
      set_config('app.current_user_role', $2, $11),
      set_config('app.anchor_id', $5, $11),
      set_config('app.can_view_cost', $6, $11),
      set_config('app.can_view_anchors', $7, $11),
      set_config('app.allowed_project_ids', $8, $11),
      set_config('app.allowed_platforms', $9, $11),
      set_config('app.data_scope', $10, $11)`,
    [
      scope.userId ? String(scope.userId) : '',
      scope.role,
      scope.userType,
      String(scope.tenantId),
      scope.anchorId ? String(scope.anchorId) : '',
      scope.canViewCost ? 'true' : 'false',
      scope.canViewAnchors ? 'true' : 'false',
      scope.allowedProjectIds.join(','),
      scope.allowedPlatforms === null ? '*' : scope.allowedPlatforms.join(','),
      scope.dataScope,
      localOnly,
    ]
  )
}

/**
 * 为内部自行管理 Pool.connect() 事务的多阶段服务（如 data-governance）提供
 * 强制注入 PostgreSQL RLS 角色与会话上下文的 Pool 代理。
 */
export async function withRlsPool<T>(
  requestOrUser: FastifyRequest | AuthUser | null | undefined,
  fn: (scopedPool: Pool, scope: ResolvedRlsScope) => Promise<T>,
  pool: Pool = getPool()
): Promise<T> {
  const user = extractUser(requestOrUser)
  const scope = await resolveUserRlsScope(pool, user)
  const cleanups: Promise<void>[] = []

  const scopedPool = new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return (...args: any[]) =>
          withRlsContext(requestOrUser, (client) => (client.query as any)(...args), pool)
      }
      if (prop === 'connect') {
        return async () => {
          const client = await target.connect()
          const originalRelease = client.release.bind(client)
          let released = false
          try {
            await applyRlsConfig(client, scope, false)
          } catch (err) {
            // P2：SET ROLE 为会话级且 RESET ALL 不会重置角色，必须显式 RESET ROLE，
            // 否则连接归还池后会以 leyova_app 身份残留，污染池内后续查询（受 RLS 拦截返回 0 行）
            await client.query('RESET ROLE').catch(() => {})
            await client.query('RESET ALL').catch(() => {})
            originalRelease()
            throw err
          }
          client.release = (destroyOrErr?: boolean | Error) => {
            if (released) return
            released = true
            const cleanup = client
              .query('ROLLBACK')
              .catch(() => {})
              // P2：RESET ALL 不重置 SET ROLE（PG 规范行为），必须先显式 RESET ROLE，
              // 避免会话级 leyova_app 身份残留在连接池中导致后续查询被 RLS 拦截
              .then(() => client.query('RESET ROLE'))
              .catch(() => {})
              .then(() => client.query('RESET ALL'))
              .catch(() => {})
              .then(() => {
                originalRelease(destroyOrErr)
              })
            cleanups.push(cleanup)
          }
          return client
        }
      }
      const val = Reflect.get(target, prop, receiver)
      return typeof val === 'function' ? val.bind(target) : val
    },
  })

  try {
    return await fn(scopedPool, scope)
  } finally {
    if (cleanups.length > 0) {
      await Promise.allSettled(cleanups)
    }
  }
}

