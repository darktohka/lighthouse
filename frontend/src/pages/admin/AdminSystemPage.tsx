import type { ReactNode } from 'react'

import { admin } from '../../api/endpoints'
import { PageHeader } from '../../components/PageHeader'
import { Box, BoxBody, BoxHeader } from '../../components/primitives/Box'
import { Label } from '../../components/primitives/Label'
import {
  ErrorState,
  LoadingState,
} from '../../components/primitives/StateViews'
import { formatBytes, formatDateTime, formatNumber } from '../../lib/format'
import { useAsync } from '../../lib/useAsync'

function Flag({ label, value }: { label: string; value: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1 text-sm">
      <span className="text-muted">{label}</span>
      <Label variant={value ? 'success' : 'muted'}>{value ? 'Enabled' : 'Disabled'}</Label>
    </div>
  )
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-sm">
      <span className="text-muted">{label}</span>
      <span className="break-all text-right font-mono text-xs">{value}</span>
    </div>
  )
}

export function AdminSystemPage() {
  const { data, error, loading, reload } = useAsync(
    (signal) => admin.system({ signal }),
    'admin-system',
  )

  if (loading && !data) return <LoadingState label="Loading system configuration…" />
  if (error) return <ErrorState error={error} onRetry={reload} />
  if (!data) return null

  const { config } = data

  return (
    <div className="space-y-4">
      <PageHeader
        title="System"
        description="Read-only view of the configuration this process loaded at boot. Change environment variables and restart to apply changes."
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Instance</h2>
          </BoxHeader>
          <BoxBody className="space-y-1">
            <Row label="Version" value={data.version} />
            <Row label="Started" value={formatDateTime(data.started_at)} />
            <Row
              label="Database"
              value={`${data.database.path ?? 'in-memory'} (${formatBytes(data.database.bytes)} + ${formatBytes(data.database.wal_bytes)} WAL)`}
            />
            <Row label="Public host" value={config.public_host} />
            <Row label="Base URL" value={config.base_url} />
            <div className="flex items-center justify-between gap-3 py-1 text-sm">
              <span className="text-muted">JWT secret</span>
              <Label variant={data.security.jwt_secret_configured ? 'success' : 'danger'}>
                {data.security.jwt_secret_configured ? 'Configured' : 'Missing'}
              </Label>
            </div>
            <div className="flex items-center justify-between gap-3 py-1 text-sm">
              <span className="text-muted">Brevo API key</span>
              <Label variant={data.security.brevo_key_configured ? 'success' : 'muted'}>
                {data.security.brevo_key_configured ? 'Configured' : 'Not set'}
              </Label>
            </div>
          </BoxBody>
        </Box>

        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Feature flags</h2>
          </BoxHeader>
          <BoxBody className="space-y-0">
            <Flag label="Registration" value={config.registration_enabled} />
            <Flag label="Password sign-in" value={config.local_login_enabled} />
            <Flag label="Anonymous access" value={config.anonymous_access_enabled} />
            <Flag label="Two-factor authentication" value={config.two_factor_enabled} />
            <Flag label="E-mail delivery" value={config.email_enabled} />
            <Flag label="Captcha" value={config.captcha_enabled} />
            <Flag label="Trust proxy headers" value={config.trust_proxy} />
            <Flag label="Secure cookie" value={config.cookie_secure} />
          </BoxBody>
        </Box>

        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">Tuning</h2>
          </BoxHeader>
          <BoxBody className="space-y-1">
            <Row label="GC grace" value={`${formatNumber(config.gc_grace_secs)} s`} />
            <Row
              label="Upload session TTL"
              value={`${formatNumber(config.ttl.upload_session_secs)} s`}
            />
            <Row label="Access token TTL" value={`${formatNumber(config.ttl.access_token_secs)} s`} />
            <Row label="Refresh token TTL" value={`${formatNumber(config.ttl.refresh_token_secs)} s`} />
            <Row label="Registry token TTL" value={`${formatNumber(config.ttl.registry_token_secs)} s`} />
            <Row label="Password reset TTL" value={`${formatNumber(config.ttl.password_reset_secs)} s`} />
            <Row
              label="Max blob size"
              value={config.max_blob_size === null ? 'unlimited' : formatBytes(config.max_blob_size)}
            />
            <Row
              label="Login rate limit"
              value={`${formatNumber(config.rate_limits.login_per_minute)} / min`}
            />
            <Row
              label="Registration rate limit"
              value={`${formatNumber(config.rate_limits.register_per_hour)} / h`}
            />
            <Row
              label="Layer cache"
              value={`${formatBytes(config.caches.layer_max_bytes)} · TTL ${formatNumber(config.caches.ttl_secs)} s`}
            />
            <Row label="Email sender" value={config.email_sender} />
            <Row
              label="Trusted proxy CIDRs"
              value={config.trusted_proxy_cidrs.length > 0 ? config.trusted_proxy_cidrs.join(', ') : 'any peer'}
            />
          </BoxBody>
        </Box>

        <Box>
          <BoxHeader>
            <h2 className="text-sm font-semibold">OpenID Connect</h2>
          </BoxHeader>
          {data.oidc_providers.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">No providers configured.</p>
          ) : (
            <ul className="divide-y divide-border">
              {data.oidc_providers.map((provider) => (
                <li key={provider.id} className="space-y-1 px-4 py-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{provider.display_name}</span>
                    <Label variant={provider.allow_signup ? 'accent' : 'muted'}>
                      {provider.allow_signup ? 'Signup allowed' : 'Existing accounts only'}
                    </Label>
                  </div>
                  <p className="break-all font-mono text-xs text-muted">{provider.issuer}</p>
                  <p className="text-xs text-muted">
                    id <code>{provider.id}</code> · {provider.mapping_count} mapping(s) ·{' '}
                    {provider.client_secret_configured ? 'confidential client' : 'public client'}
                  </p>
                  <p className="break-all text-xs text-muted">
                    callback <code>{provider.callback_url}</code>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Box>
      </div>
    </div>
  )
}
