import { cn } from "@/lib/utils";
import type { RiskLevel } from "@workspace/api-client-react";

export function getRiskColor(risk: RiskLevel | null | undefined): string {
  switch (risk) {
    case "low":
      return "text-[#22c55e] bg-[#22c55e]/10 border-[#22c55e]/20";
    case "medium":
      return "text-[#eab308] bg-[#eab308]/10 border-[#eab308]/20";
    case "high":
      return "text-[#f97316] bg-[#f97316]/10 border-[#f97316]/20";
    case "critical":
      return "text-[#ef4444] bg-[#ef4444]/10 border-[#ef4444]/20";
    default:
      return "text-muted-foreground bg-muted border-border";
  }
}

export function RiskBadge({ risk, className }: { risk: RiskLevel | null | undefined, className?: string }) {
  if (!risk) return null;
  return (
    <span className={cn("px-2.5 py-0.5 rounded text-xs font-semibold border uppercase tracking-wider", getRiskColor(risk), className)}>
      {risk} RISK
    </span>
  );
}

export function getSeverityColor(severity: string) {
  switch (severity) {
    case "info":
      return "text-blue-400 bg-blue-400/10 border-blue-400/20";
    case "low":
      return "text-emerald-400 bg-emerald-400/10 border-emerald-400/20";
    case "medium":
      return "text-amber-400 bg-amber-400/10 border-amber-400/20";
    case "high":
      return "text-orange-400 bg-orange-400/10 border-orange-400/20";
    case "critical":
      return "text-red-400 bg-red-400/10 border-red-400/20";
    default:
      return "text-muted-foreground bg-muted border-border";
  }
}

export function SeverityBadge({ severity, className }: { severity: string, className?: string }) {
  return (
    <span className={cn("px-2 py-0.5 rounded text-[10px] font-bold border uppercase", getSeverityColor(severity), className)}>
      {severity}
    </span>
  );
}
