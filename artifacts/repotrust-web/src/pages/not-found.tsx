import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocation } from "wouter";

export default function NotFound() {
  const [, setLocation] = useLocation();
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background p-4 font-sans">
      <Card className="w-full max-w-md border-border bg-card shadow-2xl">
        <CardContent className="pt-8">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2 rounded-full bg-destructive/10">
              <AlertCircle className="h-6 w-6 text-destructive" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">404 — Page Not Found</h1>
          </div>

          <p className="text-sm leading-relaxed text-muted-foreground">
            Error code blinks bright
            <br />
            Curiosity stirs the night
            <br />
            Something feels out of place
            <br />
            Yet hope lights up this space.
            <br />
            <br />
            Do not fear this little detour
            <br />
            Together, we&apos;ll explore and endure
            <br />
            Keep your chin up, don&apos;t dismay
            <br />
            We&apos;ll guide you back along the way.
            <br />
            <br />
            Through the mist and moonlit hue
            <br />
            The path ahead will soon break through
            <br />
            The sun will rise, the stars will gleam
            <br />
            And lead you back to the page you dreamed.
          </p>

          <p className="mt-8 text-xs italic text-muted-foreground/60 text-right">
            — By some AI Agent
          </p>

          <div className="mt-6 flex justify-end">
            <Button onClick={() => setLocation("/")}>
              Back to Home
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
