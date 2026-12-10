import { useEffect, useState } from 'react';
import type { AppHealthResponse } from '../../shared/api.js';
import { partscopeApi } from './api/forgeClient.js';

/**
 * Minimal Forge installation verification shell on `main`.
 * Full product screens are implemented on `feature/ui` by Anjali.
 */
export function App() {
  const [health, setHealth] = useState<AppHealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    partscopeApi
      .getHealth()
      .then((res) => {
        if (!active) return;
        if (res.ok && res.data) {
          setHealth(res.data);
        } else {
          setError(res.error?.message ?? 'Resolver returned an error');
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to reach Forge resolver outside Jira context.'
        );
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '24px', maxWidth: '720px' }}>
      <h1>PARTSCOPE</h1>
      <p>Automotive Engineering Change Intelligence — Forge Foundation Shell</p>
      {health && (
        <section>
          <h2>Backend Resolver Status</h2>
          <ul>
            <li>Service: {health.service}</li>
            <li>Version: {health.version}</li>
            <li>Dataset nodes: {health.datasetNodeCount}</li>
            <li>Storage ready: {String(health.storageReady)}</li>
            <li>Rovo manifest configured: {String(health.rovoConfiguredInManifest)}</li>
            <li>Rovo site verified: {String(health.rovoVerifiedInSite)}</li>
          </ul>
        </section>
      )}
      {error && (
        <section role="alert">
          <h2>Status</h2>
          <p>{error}</p>
        </section>
      )}
    </main>
  );
}

export default App;
