import { createContext, useContext, useState, type ReactNode } from "react";

interface Privacy { isBalanceHidden: boolean; toggleBalanceVisibility: () => void }
const PrivacyContext = createContext<Privacy>({ isBalanceHidden: true, toggleBalanceVisibility: () => {} });

/**
 * Wealthfolio 3.14.1's opaque add-on frame cannot read the host's localStorage
 * privacy preference. Keep a route-scoped, fail-closed display control instead.
 * This is display state only: evidence, calculations and exports stay exact.
 */
export function PrivacyProvider({ children }: { children: ReactNode }) {
  const [isBalanceHidden, setHidden] = useState(true);
  return <PrivacyContext.Provider value={{ isBalanceHidden, toggleBalanceVisibility: () => setHidden(v => !v) }}>
    {children}
  </PrivacyContext.Provider>;
}
export const useBalancePrivacy = () => useContext(PrivacyContext);
