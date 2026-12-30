import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import {
  Alert, AlertDescription, AlertTitle, Button, Page, PageContent, PageHeader, Skeleton,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@wealthfolio/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { calculateTax, prepareTaxInput } from "../tax-facts";
import { changeSettings, recoverSettings, restoreSettings, parseSettingsBackup, type SettingsPair } from "../settings-store";
import { useBalancePrivacy } from "./privacy";
import { EvidenceTab } from "./evidence-tab";
import { type Config, suggestGroups } from "../config";
import { engineInput, loadConfig, loadData, loadTaxFacts } from "../data";
import { HistoryTab } from "./history-tab";
import { ChecksTab } from "./checks-tab";
import { PositionsTab } from "./positions-tab";
import { PresaleTab } from "./presale-tab";
import { SalesTab } from "./sales-tab";
import { SetupTab } from "./setup-tab";
import { SlipsTab } from "./slips-tab";
import { T1135Tab } from "./t1135-tab";

/** On a phone the tabs scroll sideways instead of squeezing together. */
const KEEP = { flex: "0 0 auto" } as const;

export default function AcbPage({ ctx }: { ctx: AddonContext }) {
  const client = useQueryClient();
  const [tab, setTab] = useState<string | null>(null);
  const config = useQuery({ queryKey: ["canadian-acb", "config"], queryFn: () => loadConfig(ctx.api) });
  const facts = useQuery({ queryKey: ["canadian-acb", "facts"], queryFn: () => loadTaxFacts(ctx.api) });
  const data = useQuery({ queryKey: ["canadian-acb", "data", config.data, facts.data], queryFn: () => loadData(ctx.api,config.data!,facts.data!), enabled:!!config.data && !!facts.data, staleTime: 60_000, refetchInterval: 60_000, refetchOnWindowFocus: true });
  const input = useMemo(
    () => (data.data && config.data ? engineInput(data.data, config.data) : null),
    [data.data, config.data],
  );
  const computation = useMemo(() => {
    try { return { result: input && facts.data ? calculateTax(input, facts.data) : null, error: null }; }
    catch (e) { return { result: null, error: e instanceof Error ? e : new Error(String(e)) }; }
  }, [input, facts.data]);
  const result = computation.result;

  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tab) top.current?.scrollIntoView({ block: "end" });
  }, [tab]);

  const writeBusy = useRef(false);
  const [saving,setSaving] = useState(false);
  const exclusive = async (action:()=>Promise<void>) => {
    if(writeBusy.current)throw new Error("A settings change is already being saved. Wait for its result before editing another tab.");
    writeBusy.current=true;setSaving(true);
    try {await action();}
    finally {writeBusy.current=false;setSaving(false);}
  };
  const write = async (next:Partial<SettingsPair>, restore=false) => exclusive(async()=>{
    const expected={...(config.data?{config:config.data}:{}),...(facts.data?{facts:facts.data}:{})};
    try {
      if(restore)await restoreSettings(ctx.api.storage,next as SettingsPair,expected);
      else await changeSettings(ctx.api.storage,next,expected);
      if(next.config)client.setQueryData(["canadian-acb","config"],next.config);
      if(next.facts)client.setQueryData(["canadian-acb","facts"],next.facts);
    } catch(error) {
      await Promise.all([config.refetch(),facts.refetch()]);
      throw error;
    }
  });
  const save = (next:Config) => write({config:next});

  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const problem = config.error ?? data.error ?? facts.error ?? computation.error;
  if (problem) {
    return (
      <Shell>
        <Alert variant="destructive">
          <AlertTitle>Could not load your transactions</AlertTitle>
          <AlertDescription>
            <p>{problem.message}</p>
            <Button variant="outline" size="sm" onClick={() => { void config.refetch(); void data.refetch(); void facts.refetch(); }}>Try again</Button>
            <Button variant="outline" size="sm" onClick={async()=>{
              try {await exclusive(async()=>{await recoverSettings(ctx.api.storage);setRecoveryError(null);await Promise.all([config.refetch(),facts.refetch()]);});}
              catch(e){setRecoveryError(String(e));}
            }}>Restore previous add-on settings</Button>
            <label className="block text-sm">Restore a verified complete settings backup
              <input type="file" accept=".json,application/json" disabled={saving} onChange={async e=>{
                const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(!file)return;
                try {
                  if(file.size>5_000_000)throw new Error("Settings file is too large.");
                  const backup=parseSettingsBackup(await file.text());
                  await write(backup,true);setRecoveryError(null);
                  await Promise.all([config.refetch(),facts.refetch()]);
                } catch(error){setRecoveryError(error instanceof Error?error.message:String(error));}
              }}/>
            </label>
            {recoveryError && <p role="alert">{recoveryError}</p>}
          </AlertDescription>
        </Alert>
      </Shell>
    );
  }
  if (!input || !result || !data.data || !config.data || !facts.data) {
    return (
      <Shell>
        <div className="space-y-3" aria-label="Loading">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </Shell>
    );
  }

  const suggestions = suggestGroups(data.data.assets, config.data);
  const newAccounts = data.data.accounts.filter((a) => !config.data.accounts[a.id]).length;
  const checks = result.warnings.filter((w) => w.level !== "info").length;
  const current = tab ?? (config.data.confirmed ? "sales" : "setup");

  return (
    <Shell>
      <div ref={top} />
      {data.data.bankProblem && (
        <Alert className="mb-4">
          <AlertTitle>Exchange rates are not official</AlertTitle>
          <AlertDescription>{data.data.bankProblem} Wealthfolio's own rates were used instead.</AlertDescription>
        </Alert>
      )}
      {config.data.confirmed && (newAccounts > 0 || suggestions.length > 0) && current !== "setup" && (
        <Alert className="mb-4">
          <AlertTitle>Setup needs a look</AlertTitle>
          <AlertDescription>
            {[
              newAccounts > 0 && `${newAccounts} new account${newAccounts > 1 ? "s" : ""}`,
              suggestions.length > 0 && `${suggestions.length} possible duplicate listing${suggestions.length > 1 ? "s" : ""}`,
            ].filter(Boolean).join(" and ")}
            <Button variant="link" size="sm" onClick={() => setTab("setup")}>Open setup</Button>
          </AlertDescription>
        </Alert>
      )}
      <fieldset disabled={saving} className="contents"><Tabs value={current} onValueChange={value=>{if(!writeBusy.current)setTab(value);}}>
        <TabsList className="mb-4" style={{ maxWidth: "100%", overflowX: "auto", justifyContent: "flex-start" }}>
          <TabsTrigger style={KEEP} value="sales">Sales</TabsTrigger>
          <TabsTrigger style={KEEP} value="presale">Before you sell</TabsTrigger>
          <TabsTrigger style={KEEP} value="history">ACB history</TabsTrigger>
          <TabsTrigger style={KEEP} value="positions">Cost base</TabsTrigger>
          <TabsTrigger style={KEEP} value="slips">T3 slips</TabsTrigger>
          <TabsTrigger style={KEEP} value="t1135">T1135</TabsTrigger>
          <TabsTrigger style={KEEP} value="checks">Checks{checks > 0 ? ` (${checks})` : ""}</TabsTrigger>
          <TabsTrigger style={KEEP} value="evidence">Evidence &amp; openings</TabsTrigger>
          <TabsTrigger style={KEEP} value="setup">Setup</TabsTrigger>
        </TabsList>
        <TabsContent value="sales"><SalesTab ctx={ctx} result={result} today={data.data.today} onChecks={() => setTab("checks")} /></TabsContent>
        <TabsContent value="presale">{result.warnings.some(w=>w.level==="error")
          ? <Alert><AlertTitle>Resolve incomplete tax evidence first</AlertTitle><AlertDescription>Sale estimates require complete openings, dates and source mappings.</AlertDescription></Alert>
          : <PresaleTab ctx={ctx} data={data.data} input={prepareTaxInput(input,facts.data).input} result={result} />}</TabsContent>
        <TabsContent value="history"><HistoryTab ctx={ctx} history={result.history} /></TabsContent>
        <TabsContent value="positions"><PositionsTab positions={result.positions} /></TabsContent>
        <TabsContent value="slips"><SlipsTab data={data.data} input={prepareTaxInput(input,facts.data).input} result={result} config={config.data} onSave={save} /></TabsContent>
        <TabsContent value="t1135"><T1135Tab data={data.data} input={prepareTaxInput(input,facts.data).input} result={result} config={config.data} onSave={save} onChecks={() => setTab("checks")} /></TabsContent>
        <TabsContent value="checks"><ChecksTab warnings={result.warnings} /></TabsContent>
        <TabsContent value="evidence"><EvidenceTab key={JSON.stringify(facts.data)} ctx={ctx} data={data.data} config={config.data} facts={facts.data}
          onSave={next=>write({facts:next})}
          onRestore={(nextConfig,nextFacts)=>write({config:nextConfig,facts:nextFacts},true)}/></TabsContent>
        <TabsContent value="setup">
          <SetupTab
            key={JSON.stringify(config.data)}
            accounts={data.data.accounts}
            assets={data.data.assets}
            config={config.data}
            onSave={async (next) => { await save(next); setTab("sales"); }}
          />
        </TabsContent>
      </Tabs></fieldset>
      <p className="text-muted-foreground mt-6 text-xs">
        Not tax advice. Check these figures against your slips and statements before you file.
      </p>
    </Shell>
  );
}

const Shell = ({ children }: { children: React.ReactNode }) => {
  const { isBalanceHidden, toggleBalanceVisibility } = useBalancePrivacy();
  return <Page>
    <PageHeader heading="Canadian Tax Toolkit" />
    <PageContent>
      <div className="mb-4 flex items-center gap-3">
        <Button variant="outline" size="sm" onClick={toggleBalanceVisibility} aria-pressed={isBalanceHidden}>
          {isBalanceHidden ? "Show amounts" : "Hide amounts"}
        </Button>
        <p className="text-muted-foreground text-xs">Display privacy for this add-on. Exports contain full figures.</p>
      </div>
      {children}
    </PageContent>
  </Page>;
};
