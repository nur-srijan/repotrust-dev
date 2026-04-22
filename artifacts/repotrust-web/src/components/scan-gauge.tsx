import { useEffect, useState } from "react";
import type { RiskLevel } from "@workspace/api-client-react";

export function ScanGauge({ score, risk }: { score: number, risk: RiskLevel | null | undefined }) {
  const [animatedScore, setAnimatedScore] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setAnimatedScore(score);
    }, 100);
    return () => clearTimeout(timer);
  }, [score]);

  const getStrokeColor = (r: RiskLevel | null | undefined) => {
    switch (r) {
      case "low": return "#22c55e"; // green
      case "medium": return "#eab308"; // yellow
      case "high": return "#f97316"; // orange
      case "critical": return "#ef4444"; // red
      default: return "hsl(var(--primary))";
    }
  };

  const radius = 90;
  const circumference = 2 * Math.PI * radius;
  // Use a semi-circle (half circumference)
  const arcLength = circumference / 2;
  const strokeDashoffset = arcLength - (animatedScore / 100) * arcLength;

  return (
    <div className="relative w-64 h-36 flex flex-col items-center justify-end mx-auto">
      <svg className="absolute top-0 w-full h-full" viewBox="0 0 200 100">
        {/* Background Arc */}
        <path
          d="M 10 90 A 80 80 0 0 1 190 90"
          fill="none"
          stroke="currentColor"
          strokeWidth="12"
          className="text-muted/30"
          strokeLinecap="round"
        />
        {/* Foreground Arc */}
        <path
          d="M 10 90 A 80 80 0 0 1 190 90"
          fill="none"
          stroke={getStrokeColor(risk)}
          strokeWidth="12"
          strokeDasharray={`${arcLength} ${arcLength}`}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          className="transition-all duration-1000 ease-out"
        />
      </svg>
      <div className="absolute bottom-2 flex flex-col items-center">
        <span className="text-5xl font-bold tracking-tighter tabular-nums">
          {Math.round(animatedScore)}
        </span>
        <span className="text-xs text-muted-foreground uppercase tracking-widest mt-1">
          Trust Score
        </span>
      </div>
    </div>
  );
}
