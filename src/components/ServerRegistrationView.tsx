import { useState, type FormEvent } from 'react';
import { formatTimestamp } from '../lib/formatters';
import {
  HOSPITAL_SERVER_TYPES,
  type HospitalServerType,
  type RegisteredServerRecord,
  type ServerTypeCoverage,
} from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface ServerRegistrationViewProps {
  registeredServers: RegisteredServerRecord[];
  coverage: ServerTypeCoverage[];
  onRefresh: () => Promise<void>;
}

export function ServerRegistrationView({
  registeredServers,
  coverage,
  onRefresh,
}: ServerRegistrationViewProps) {
  const [serverId, setServerId] = useState('');
  const [serverName, setServerName] = useState('');
  const [serverType, setServerType] = useState<HospitalServerType>(HOSPITAL_SERVER_TYPES[0]);
  const [authRecovery, setAuthRecovery] = useState(false);
  const [allowedServicesText, setAllowedServicesText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedCreds, setIssuedCreds] = useState<{
    serverId: string;
    token: string;
  } | null>(null);
  const [editingServer, setEditingServer] = useState<string | null>(null);
  const [editAuthEnabled, setEditAuthEnabled] = useState(false);
  const [editServicesInput, setEditServicesInput] = useState('');

  const backendOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const authorizedServices = allowedServicesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch('/api/servers/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverId: serverId.trim(),
          serverName: serverName.trim(),
          serverType,
          authorizedRecoveryEnabled: authRecovery,
          authorizedServices,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        agentToken?: string;
        server?: RegisteredServerRecord;
      };
      if (!res.ok) {
        setError(json.error ?? 'Failed to register server.');
      } else {
        setIssuedCreds({
          serverId: json.server?.serverId ?? serverId.trim(),
          token: json.agentToken ?? '',
        });
        setServerId('');
        setServerName('');
        setAllowedServicesText('');
        setAuthRecovery(false);
        await onRefresh();
      }
    } catch {
      setError('Network error while registering server.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRotateToken(id: string) {
    setError(null);
    const res = await fetch(`/api/servers/${encodeURIComponent(id)}/rotate-token`, {
      method: 'POST',
    });
    const json = (await res.json()) as { agentToken?: string; error?: string };
    if (!res.ok) {
      setError(json.error ?? 'Failed to rotate token.');
      return;
    }
    if (json.agentToken) {
      setIssuedCreds({ serverId: id, token: json.agentToken });
    }
    await onRefresh();
  }

  async function handleSaveAuthorization(id: string) {
    setError(null);
    const services = editServicesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const res = await fetch(`/api/servers/${encodeURIComponent(id)}/authorization`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        authorizedRecoveryEnabled: editAuthEnabled,
        authorizedServices: services,
      }),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? 'Failed to update recovery authorization.');
      return;
    }
    setEditingServer(null);
    await onRefresh();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(`/api/servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      if (issuedCreds?.serverId === id) setIssuedCreds(null);
      await onRefresh();
    }
  }

  return (
    <div className="space-y-6">
      {/* Hospital Server Types Status Overview */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">
            Hospital Server Types & Live Agent Connection Coverage
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Servers remain Not Registered or Disconnected until an authorized Python monitoring agent connects and pushes live telemetry.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200">
          {coverage.map((item) => (
            <div key={item.serverType} className="p-4 flex flex-col justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-slate-900 leading-snug">
                  {item.serverType}
                </p>
                <p className="text-xs text-slate-500 font-mono tabular-nums mt-1">
                  {item.registeredCount} registered · {item.connectedCount} connected
                </p>
              </div>
              <div>
                <StatusBadge label={item.status} />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Issued Agent Token Banner */}
      {issuedCreds && (
        <div className="bg-blue-50 border border-blue-200 rounded-md p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-blue-950">
              Agent Credentials Issued for {issuedCreds.serverId} (Shown Once)
            </h3>
            <button
              type="button"
              onClick={() => setIssuedCreds(null)}
              className="text-xs font-medium text-blue-800 hover:underline"
            >
              Dismiss
            </button>
          </div>
          <p className="text-xs text-blue-900">
            Store this Bearer token securely. Only a SHA-256 hash is kept in SQLite. Run the Python monitoring agent on the target machine:
          </p>
          <pre className="bg-white border border-blue-200 rounded p-3 text-xs font-mono text-slate-900 overflow-x-auto whitespace-pre-wrap break-all">
{`pip install -r agent/requirements.txt
python3 agent/hospital_agent.py \\
  --backend-url "${backendOrigin}" \\
  --server-id "${issuedCreds.serverId}" \\
  --token "${issuedCreds.token}" \\
  --interval 5`}
          </pre>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Registration Form */}
        <section className="bg-white border border-slate-200 rounded-md p-4 xl:col-span-1">
          <h3 className="text-sm font-semibold text-slate-900 pb-2 border-b border-slate-200">
            Register Hospital Server
          </h3>

          <form onSubmit={(e) => void handleRegister(e)} className="mt-4 space-y-3.5 text-xs">
            {error && (
              <div role="alert" className="bg-red-50 border border-red-200 rounded p-2.5 text-red-800">
                {error}
              </div>
            )}

            <div>
              <label htmlFor="reg-server-id" className="block font-medium text-slate-700 mb-1">
                Unique Server ID
              </label>
              <input
                id="reg-server-id"
                type="text"
                required
                value={serverId}
                onChange={(e) => setServerId(e.target.value)}
                placeholder="e.g. SRV-HIS-01"
                className="w-full px-3 py-1.5 border border-slate-300 rounded text-slate-900 font-mono"
              />
            </div>

            <div>
              <label htmlFor="reg-server-name" className="block font-medium text-slate-700 mb-1">
                Server Name
              </label>
              <input
                id="reg-server-name"
                type="text"
                required
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
                placeholder="e.g. Main Clinical EHR Host"
                className="w-full px-3 py-1.5 border border-slate-300 rounded text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="reg-server-type" className="block font-medium text-slate-700 mb-1">
                Hospital Server Type
              </label>
              <select
                id="reg-server-type"
                value={serverType}
                onChange={(e) => setServerType(e.target.value as HospitalServerType)}
                className="w-full px-3 py-1.5 border border-slate-300 rounded text-slate-900 bg-white"
              >
                {HOSPITAL_SERVER_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </div>

            <div className="pt-1 border-t border-slate-200 space-y-2">
              <label className="inline-flex items-center gap-2 text-slate-800 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={authRecovery}
                  onChange={(e) => setAuthRecovery(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700"
                />
                <span>Authorize Remote Service Recovery</span>
              </label>
              <p className="text-slate-500">
                Requires explicit service allowlist and agent started with --allow-recovery.
              </p>

              {authRecovery && (
                <div>
                  <label htmlFor="reg-services" className="block font-medium text-slate-700 mb-1">
                    Allowlisted Service Names (comma-separated)
                  </label>
                  <input
                    id="reg-services"
                    type="text"
                    value={allowedServicesText}
                    onChange={(e) => setAllowedServicesText(e.target.value)}
                    placeholder="e.g. hospital-his, nginx"
                    className="w-full px-3 py-1.5 border border-slate-300 rounded text-slate-900 font-mono"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2 px-3 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-50"
            >
              {submitting ? 'Registering...' : 'Register Server & Generate API Token'}
            </button>
          </form>
        </section>

        {/* Registered Servers Table */}
        <section className="bg-white border border-slate-200 rounded-md overflow-hidden xl:col-span-2">
          <div className="px-4 py-3 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Registered Live Agent Servers ({registeredServers.length})
            </h3>
            <p className="text-xs text-slate-500">
              Connection status turns Connected only while active agent heartbeats arrive within 20s
            </p>
          </div>

          {registeredServers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No servers are registered yet. Register a server on the left to issue an authenticated agent token.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="px-4 py-2.5">Server Identity</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Host / Last Seen</th>
                    <th className="px-4 py-2.5">Recovery Policy</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {registeredServers.map((srv) => (
                    <tr key={srv.serverId} className="hover:bg-slate-50/70 align-top">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{srv.serverName}</div>
                        <div className="font-mono text-slate-600 mt-0.5">
                          {srv.serverId} · {srv.tokenPrefix}…
                        </div>
                        <div className="text-slate-500 mt-0.5">{srv.serverType}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusBadge label={srv.connectionStatus} />
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        <div className="font-mono">{srv.hostname ?? 'No agent connected yet'}</div>
                        <div className="text-slate-500 mt-0.5">
                          {srv.lastSeenAt ? formatTimestamp(srv.lastSeenAt) : 'Never seen'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {editingServer === srv.serverId ? (
                          <div className="space-y-2 min-w-[190px]">
                            <label className="inline-flex items-center gap-1.5 text-slate-800 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={editAuthEnabled}
                                onChange={(e) => setEditAuthEnabled(e.target.checked)}
                              />
                              <span>Admin Authorized</span>
                            </label>
                            <input
                              type="text"
                              value={editServicesInput}
                              onChange={(e) => setEditServicesInput(e.target.value)}
                              placeholder="svc1, svc2"
                              className="w-full px-2 py-1 border border-slate-300 rounded font-mono text-xs"
                            />
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleSaveAuthorization(srv.serverId)}
                                className="px-2 py-1 bg-blue-700 text-white rounded"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingServer(null)}
                                className="px-2 py-1 border border-slate-300 rounded"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div>
                            <span
                              className={`font-medium ${
                                srv.authorizedRecoveryEnabled ? 'text-blue-800' : 'text-slate-600'
                              }`}
                            >
                              {srv.authorizedRecoveryEnabled ? 'Authorized' : 'Manual Only'}
                            </span>
                            <div className="text-slate-500 mt-0.5">
                              Agent flag: {srv.supportsRecovery ? 'Enabled' : 'Disabled'}
                            </div>
                            {srv.authorizedServices.length > 0 && (
                              <div className="font-mono text-slate-600 mt-0.5">
                                Allow: {srv.authorizedServices.join(', ')}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex flex-col sm:flex-row gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingServer(srv.serverId);
                              setEditAuthEnabled(srv.authorizedRecoveryEnabled);
                              setEditServicesInput(srv.authorizedServices.join(', '));
                            }}
                            className="px-2 py-1 border border-slate-200 rounded hover:bg-slate-50 text-slate-700"
                          >
                            Policy
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRotateToken(srv.serverId)}
                            className="px-2 py-1 border border-slate-200 rounded hover:bg-slate-50 text-slate-700"
                          >
                            Rotate Token
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(srv.serverId)}
                            className="px-2 py-1 border border-red-200 rounded hover:bg-red-50 text-red-700"
                          >
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Agent Setup & Second Machine Instructions */}
      <section className="bg-slate-50 border border-slate-200 rounded-md p-4 text-xs text-slate-700 space-y-2">
        <h3 className="text-sm font-semibold text-slate-900">
          Connecting a Second Linux/Windows Machine via Python Agent
        </h3>
        <ol className="list-decimal list-inside space-y-1">
          <li>Register the machine above and copy the generated Bearer token.</li>
          <li>Copy <code className="font-mono bg-white px-1 border border-slate-200 rounded">agent/hospital_agent.py</code> and <code className="font-mono bg-white px-1 border border-slate-200 rounded">agent/requirements.txt</code> onto the target machine.</li>
          <li>Install dependencies with <code className="font-mono bg-white px-1 border border-slate-200 rounded">pip install -r agent/requirements.txt</code> and launch with <code className="font-mono bg-white px-1 border border-slate-200 rounded">--backend-url {backendOrigin} --server-id &lt;ID&gt; --token &lt;TOKEN&gt;</code>.</li>
          <li>To monitor specific OS services, add <code className="font-mono bg-white px-1 border border-slate-200 rounded">--services nginx,postgresql</code>; to permit remote recovery for allowlisted services only, add <code className="font-mono bg-white px-1 border border-slate-200 rounded">--allow-recovery --allowed-services nginx</code>.</li>
        </ol>
      </section>
    </div>
  );
}
