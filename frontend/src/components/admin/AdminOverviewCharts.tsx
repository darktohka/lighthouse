import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useId } from 'react'

import { TOOLTIP_STYLE, useChartColors } from '../chartTheme'
import { formatBytes, formatNumber } from '../../lib/format'

export type AdminSeriesPoint = { day: string; count: number }

/** Fills missing calendar days with zero so the axis stays continuous. */
function fillDays(points: readonly AdminSeriesPoint[], days = 30): AdminSeriesPoint[] {
  const byDay = new Map(points.map((point) => [point.day, point.count]))
  const result: AdminSeriesPoint[] = []
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(today)
    date.setUTCDate(date.getUTCDate() - offset)
    const day = date.toISOString().slice(0, 10)
    result.push({ day, count: byDay.get(day) ?? 0 })
  }
  return result
}

export type AdminRepositorySize = { name: string; size: number }

function shortDay(day: string): string {
  return day.slice(5)
}

/** Horizontal bars for the largest repositories, sized against total content. */
export function StorageBreakdown({
  data,
  total,
}: {
  data: readonly AdminRepositorySize[]
  total: number
}) {
  if (data.length === 0) {
    return <p className="text-sm text-muted">No repository content yet.</p>
  }
  const ceiling = Math.max(total, ...data.map((entry) => entry.size), 1)
  return (
    <ul className="space-y-1.5">
      {data.map((entry) => (
        <li key={entry.name} className="text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate font-mono" title={entry.name}>
              {entry.name}
            </span>
            <span className="shrink-0 text-muted">{formatBytes(entry.size)}</span>
          </div>
          <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-neutral-subtle">
            <div
              className="h-full rounded-full bg-accent"
              style={{
                width: `${Math.max(2, Math.round((entry.size / ceiling) * 100))}%`,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}


export function AdminActivityChart({
  data,
  label,
  tone = 'accent',
}: {
  data: readonly AdminSeriesPoint[]
  label: string
  tone?: 'accent' | 'success'
}) {
  const colors = useChartColors()
  const rows = fillDays(data)
  const stroke = tone === 'success' ? colors.success : colors.accent
  const gradientId = `admin-${tone}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <div className="h-40" role="img" aria-label={`${label}, last 30 days`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity={0.35} />
              <stop offset="100%" stopColor={stroke} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={colors.grid} vertical={false} />
          <XAxis
            dataKey="day"
            tickFormatter={shortDay}
            interval={6}
            tick={{ fill: colors.muted, fontSize: 10 }}
            axisLine={{ stroke: colors.border }}
            tickLine={false}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fill: colors.muted, fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={36}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            labelFormatter={(day) => String(day)}
            formatter={(value) => [formatNumber(Number(value)), label]}
          />
          <Area
            type="monotone"
            dataKey="count"
            name={label}
            stroke={stroke}
            strokeWidth={2}
            fill={`url(#${gradientId})`}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
