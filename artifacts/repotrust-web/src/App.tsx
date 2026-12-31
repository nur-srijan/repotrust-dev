import {
  Switch,
  Route,
  Router as WouterRouter,
  Redirect,
} from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AuthProvider,
  SignedInGate,
  SignInRoute,
  SignUpRoute,
} from "@/auth";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";

import { Home } from "@/pages/home";
import { ScanDetail } from "@/pages/scan-detail";
import { ScanFindings } from "@/pages/scan-findings";
import { History } from "@/pages/history";
import { Settings } from "@/pages/settings";

const queryClient = new QueryClient();

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function Protected({ children }: { children: React.ReactNode }) {
  return (
    <SignedInGate fallback={<Redirect to="/sign-in" />}>
      {children}
    </SignedInGate>
  );
}

function AppRoutes() {
  return (
    <TooltipProvider>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/sign-in/*?" component={SignInRoute} />
        <Route path="/sign-up/*?" component={SignUpRoute} />
        <Route path="/scan/:id/findings" component={ScanFindings} />
        <Route path="/scan/:id" component={ScanDetail} />
        <Route path="/history">
          <Protected>
            <History />
          </Protected>
        </Route>
        <Route path="/settings">
          <Protected>
            <Settings />
          </Protected>
        </Route>
        <Route component={NotFound} />
      </Switch>
      <Toaster />
    </TooltipProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </QueryClientProvider>
    </WouterRouter>
  );
}

export default App;
