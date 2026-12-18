import React, { createContext, useContext } from 'react';

export interface GmpStatusContextValue {
  hasApiKey: boolean;
  authFailed: boolean;
  quotaExceeded: boolean;
  /** True when a Google Maps API key is configured and neither auth failure nor quota exhaustion occurred */
  canUseGoogleMaps: boolean;
  configLoaded: boolean;
}

const DEFAULT_GMP_STATUS: GmpStatusContextValue = {
  hasApiKey: false,
  authFailed: false,
  quotaExceeded: false,
  canUseGoogleMaps: false,
  configLoaded: true,
};

export const GmpStatusContext =
  createContext<GmpStatusContextValue>(DEFAULT_GMP_STATUS);

export function useGmpStatus(): GmpStatusContextValue {
  return useContext(GmpStatusContext);
}

export const GmpStatusProvider: React.FC<{
  value: GmpStatusContextValue;
  children: React.ReactNode;
}> = ({ value, children }) =>
  React.createElement(GmpStatusContext.Provider, { value }, children);
