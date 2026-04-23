import { useMemo } from "react";
import { useLocation } from "wouter";
import {
  LineChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ReferenceLine,
} from "recharts";
import {
  useListScans,
  getListScansQueryKey,
  type ScanSummary,
} from "@workspace/api-client-react";
import { Card } from "@/components/ui/card";
import { TrendingUp } from "lucide-react";

type Props = {
  repoFullName: string;
  currentScanId: string;
};

export function ScoreSparkline({ repoFullName, currentScanId }: Props) {
  const [, setLocation] = useLocation();
  const params = { limit: 50, repoFullName };
  const { data } = useListScans(params, {
    query: {
      queryKey: getListScansQueryKey(params),
      enabled: !!repoFullName,
    },
  });

  const points = useMemo(() => {
    const completed = (data ?? []).filter(
      (s: ScanSummary) => s.status === "complete" && typeof s.score === "number",
    );
    const sorted = [...completed].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    return sorted.map((s) => ({
      id: s.id,
      score: s.score as number,
      ts: new Date(s.createdAt).getTime(),
      label: new Date(s.createdAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      }),
      isCurrent: s.id === currentScanId,
    }));
  }, [data, currentScanId]);

  if (points.length < 2) return null;

  const first = points[0].score;
  const last = points[points.length - 1].score;
  const delta = last - first;
  const trendColor =
    delta > 0
      ? "text-emerald-400"
      : delta < 0
        ? "text-red-400"
        : "text-muted-foreground";
  const trendSign = delta > 0 ? "+" : "";

  return (
    <Card className="p-6 bg-card border-border" data-testid="card-score-history">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
          <TrendingUp className="w-4 h-4" /> Score History
        </h3>
        <div className="flex items-center gap-3 text-sm font-mono">
          <span className="text-muted-foreground">{points.length} scans</span>
          <span className={trendColor}>
            {trendSign}
            {delta} pts
          </span>
        </div>
      </div>
      <div className="h-32 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={points}
            margin={{ top: 8, right: 8, bottom: 0, left: -16 }}
            onClick={(e) => {
              const payload = (e?.activePayload?.[0]?.payload ?? null) as
                | { id?: string }
                | null;
              if (payload?.id && payload.id !== currentScanId) {
                setLocation(`/scan/${payload.id}`);
              }
            }}
          >
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              domain={[0, 100]}
              tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
              axisLine={false}
              tickLine={false}
              width={32}
            />
            <ReferenceLine y={70} stroke="hsl(var(--border))" strokeDasharray="3 3" />
            <ReferenceLine y={40} stroke="hsl(var(--border))" strokeDasharray="3 3" />
            <Tooltip
              contentStyle={{
                background: "hsl(var(--card))",
                border: "1px solid hsl(var(--border))",
                borderRadius: 8,
                fontSize: 12,
              }}
              formatter={(value: number) => [`${value}`, "Score"]}
              labelFormatter={(_, items) => {
                const p = items?.[0]?.payload as { ts?: number } | undefined;
                return p?.ts ? new Date(p.ts).toLocaleString() : "";
              }}
            />
            <Line
              type="monotone"
              dataKey="score"
              stroke="hsl(var(--primary))"
              strokeWidth={2}
              dot={(props: { cx?: number; cy?: number; payload?: { isCurrent?: boolean }; index?: number }) => {
                const isCurrent = props.payload?.isCurrent;
                const cx = props.cx ?? 0;
                const cy = props.cy ?? 0;
                return (
                  <circle
                    key={`dot-${props.index ?? 0}`}
                    cx={cx}
                    cy={cy}
                    r={isCurrent ? 5 : 3}
                    fill={isCurrent ? "hsl(var(--primary))" : "hsl(var(--card))"}
                    stroke="hsl(var(--primary))"
                    strokeWidth={2}
                    style={{ cursor: "pointer" }}
                  />
                );
              }}
              activeDot={{ r: 6 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-3">
        <p className="text-xs text-muted-foreground mb-2">
          Click any point or pill to view that scan.
        </p>
        <div
          className="flex gap-1.5 overflow-x-auto pb-1"
          role="list"
          aria-label="Scan history"
        >
          {points.map((p) => (
            <button
              key={p.id}
              role="listitem"
              type="button"
              onClick={() => {
                if (p.id !== currentScanId) setLocation(`/scan/${p.id}`);
              }}
              disabled={p.id === currentScanId}
              aria-current={p.id === currentScanId ? "true" : undefined}
              aria-label={`Scan on ${new Date(p.ts).toLocaleString()} scored ${p.score}`}
              className={`shrink-0 px-2 py-1 rounded-md text-xs font-mono border transition-colors ${
                p.isCurrent
                  ? "bg-primary text-primary-foreground border-primary cursor-default"
                  : "border-border hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              }`}
              data-testid={`history-pill-${p.id}`}
            >
              {p.label} · {p.score}
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}
