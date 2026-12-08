import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { formatTimestamp } from '../lib/formatters';
import { formatNetworkRate, REQUIRED_CSV_COLUMNS } from '../lib/monitoringLogic';
import type { CsvImportHistoryRecord, ImportedMetricRecord } from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface ImportMonitoringDataViewProps {
  onRefreshDashboard: () => Promise<void>;
}

interface UploadSummary {
  filename: string;
  acceptedCount: number;
  rejectedCount: number;
  duplicateCount: number;
  rejectedRows: Array<{ rowNumber: number; reason: string }>;
  duplicateRows: Array<{ rowNumber: number; serverId: string; timestamp: string }>;
}

export function ImportMonitoringDataView({
  onRefreshDashboard,
}: ImportMonitoringDataViewProps) {
  const [history, setHistory] = useState<CsvImportHistoryRecord[]>([]);
  const [records, setRecords] = useState<ImportedMetricRecord[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const loadImports = useCallback(async () => {
    try {
      const res = await fetch('/api/imports/history');
      if (!res.ok) throw new Error('Failed to load import history.');
      const json = (await res.json()) as {
        history: CsvImportHistoryRecord[];
        records: ImportedMetricRecord[];
      };
      setHistory(json.history);
      setRecords(json.records);
    } catch {
      setError('Unable to load CSV import history from SQLite.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadImports();
  }, [loadImports]);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
    setError(null);
    setUploadSummary(null);
  }

  async function handleUploadCsv() {
    if (!selectedFile) {
      setError('Please select a .csv file to upload.');
      return;
    }

    setUploading(true);
    setError(null);
    setUploadSummary(null);

    try {
      const csvContent = await selectedFile.text();
      const res = await fetch('/api/imports/csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: selectedFile.name,
          csvContent,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        acceptedCount?: number;
        rejectedCount?: number;
        duplicateCount?: number;
        rejectedRows?: Array<{ rowNumber: number; reason: string }>;
        duplicateRows?: Array<{ rowNumber: number; serverId: string; timestamp: string }>;
      };

      if (!res.ok) {
        setError(json.error ?? 'CSV validation failed.');
      } else {
        setUploadSummary({
          filename: selectedFile.name,
          acceptedCount: json.acceptedCount ?? 0,
          rejectedCount: json.rejectedCount ?? 0,
          duplicateCount: json.duplicateCount ?? 0,
          rejectedRows: json.rejectedRows ?? [],
          duplicateRows: json.duplicateRows ?? [],
        });
        await Promise.all([loadImports(), onRefreshDashboard()]);
      }
    } catch {
      setError('Failed to read or upload CSV file.');
    } finally {
      setUploading(false);
    }
  }

  function handleDownloadTemplate() {
    const link = document.createElement('a');
    link.href = '/api/imports/template';
    link.download = 'monitoring_template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  return (
    <div className="space-y-6">
      {/* CSV Upload Card */}
      <section className="bg-white border border-slate-200 rounded-md p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Import Monitoring Data (Method B: Manual CSV Upload)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload historical or offline server telemetry CSVs. Records are validated strictly and deduplicated by (server_id, timestamp, source).
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded whitespace-nowrap shrink-0"
          >
            Download CSV Template
          </button>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs">
          <p className="font-semibold text-slate-800">Required CSV Columns</p>
          <p className="font-mono text-slate-600 mt-1 break-all">
            {REQUIRED_CSV_COLUMNS.join(', ')}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1">
            <label htmlFor="csv-file-input" className="sr-only">
              Select CSV monitoring file
            </label>
            <input
              id="csv-file-input"
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              className="block w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:text-xs file:font-medium file:bg-white file:text-slate-800 hover:file:bg-slate-50"
            />
          </div>
          <button
            type="button"
            disabled={uploading || !selectedFile}
            onClick={() => void handleUploadCsv()}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded disabled:opacity-50 whitespace-nowrap"
          >
            {uploading ? 'Validating & Importing...' : 'Validate & Import CSV'}
          </button>
        </div>

        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 rounded p-3 text-xs text-red-800">
            {error}
          </div>
        )}

        {uploadSummary && (
          <div
            data-testid="csv-upload-summary"
            className="border border-slate-200 rounded-md p-4 bg-slate-50/70 space-y-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                Import Batch Result: {uploadSummary.filename}
              </span>
              <div className="flex items-center gap-3 font-mono tabular-nums">
                <span className="text-green-700 font-semibold">
                  Accepted: {uploadSummary.acceptedCount}
                </span>
                <span className="text-red-700 font-semibold">
                  Rejected: {uploadSummary.rejectedCount}
                </span>
                <span className="text-orange-700 font-semibold">
                  Duplicates Skipped: {uploadSummary.duplicateCount}
                </span>
              </div>
            </div>

            {uploadSummary.rejectedRows.length > 0 && (
              <div className="bg-white border border-red-200 rounded p-2.5 text-red-800">
                <p className="font-semibold mb-1">Rejected Row Details:</p>
                <ul className="list-disc list-inside space-y-0.5">
                  {uploadSummary.rejectedRows.slice(0, 8).map((r) => (
                    <li key={r.rowNumber}>
                      Row {r.rowNumber}: {r.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {uploadSummary.duplicateRows.length > 0 && (
              <div className="bg-white border border-orange-200 rounded p-2.5 text-orange-800">
                <p className="font-semibold mb-1">Duplicate Rows Skipped:</p>
                <ul className="list-disc list-inside space-y-0.5">
                  {uploadSummary.duplicateRows.slice(0, 8).map((d) => (
                    <li key={`${d.rowNumber}-${d.serverId}-${d.timestamp}`}>
                      Row {d.rowNumber}: {d.serverId} @ {d.timestamp}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Import History Table */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            CSV Import History ({history.length})
          </h3>
        </div>
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading import history...</div>
        ) : history.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No CSV files have been uploaded yet. Download the template above to test an import.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Import ID</th>
                  <th className="px-4 py-2.5">Filename</th>
                  <th className="px-4 py-2.5">Upload Timestamp</th>
                  <th className="px-4 py-2.5 text-right">Accepted</th>
                  <th className="px-4 py-2.5 text-right">Rejected</th>
                  <th className="px-4 py-2.5 text-right">Duplicates</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {history.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                      {item.importCode}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{item.filename}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {formatTimestamp(item.uploadedAt)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-green-700 font-semibold">
                      {item.acceptedRows}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-red-700">
                      {item.rejectedRows}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-orange-700">
                      {item.duplicateRows}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={item.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Imported Records Ledger */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Imported Monitoring Records ({records.length})
            </h3>
            <p className="text-xs text-slate-500">
              Stored separately from live agent telemetry
            </p>
          </div>
          <StatusBadge label="CSV Import" />
        </div>
        {records.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No imported monitoring rows stored yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5 text-right">CPU</th>
                  <th className="px-4 py-2.5 text-right">Memory</th>
                  <th className="px-4 py-2.5 text-right">Disk</th>
                  <th className="px-4 py-2.5 text-right">Network</th>
                  <th className="px-4 py-2.5">Service</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {records.slice(0, 50).map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-slate-900">{row.serverName}</div>
                      <div className="text-slate-500 font-mono">
                        {row.serverId} · {row.serverType}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {formatTimestamp(row.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.cpuUsage.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.memoryUsage.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.diskUsage.toFixed(2)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-700 whitespace-nowrap">
                      ↓ {formatNetworkRate(row.networkDownload)} · ↑ {formatNetworkRate(row.networkUpload)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={row.serviceStatus} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
