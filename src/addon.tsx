import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AddonContext, AddonEnableFunction } from "@wealthfolio/addon-sdk";
import AcbPage from "./pages/acb-page";

// The host owns the React root and mounts the route component without the
// add-on context, so keep the context from enable time.
let addonCtx: AddonContext | undefined;

const AcbRoute = () => (
  <QueryClientProvider client={addonCtx!.api.query.getClient() as QueryClient}>
    <AcbPage ctx={addonCtx!} />
  </QueryClientProvider>
);

const enable: AddonEnableFunction = (ctx) => {
  addonCtx = ctx;
  // The id matches contributes.routes in manifest.json.
  ctx.router.add({ id: "canadian-acb", path: "/addons/canadian-acb-addon", component: AcbRoute });
  ctx.onDisable(() => {
    addonCtx = undefined;
  });
};

export default enable;
