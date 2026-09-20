import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpCircle, CheckCircle2, Download, ExternalLink, HardDrive, LoaderCircle, RefreshCw, Trash2 } from "lucide-react";

type StatusFilter = "all" | "installed" | "updates" | "not-installed";

const formatBytes = (value: number) =>
  value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`;

/**
 * Script management for the connected MiSTer / SuperStation One.
 *
 * The catalog comes from each script's own downloader database (the manifests
 * `update_all.sh` reads), and a script counts as outdated when the bytes on
 * the device no longer hash to what its repository currently publishes. The
 * catalog is browsable with no device; status, install, update, and remove
 * need one.
 */
export function MiSTerScripts({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [catalog, setCatalog] = useState<MiSTerScriptEntry[] | null>(null);
  const [unavailable, setUnavailable] = useState<{ packageId: string; name: string; reason: string }[]>([]);
  const [catalogError, setCatalogError] = useState("");
  const [states, setStates] = useState<Record<string, MiSTerScriptState> | null>(null);
  const [unmanaged, setUnmanaged] = useState<string[]>([]);
  const [status, setStatus] = useState("Checking your connected MiSTer…");
  const [scanning, setScanning] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [progress, setProgress] = useState<Record<string, MiSTerScriptProgress>>({});
  // "Update all" walks a queue across awaits, and must stop when the page goes away.
  const mounted = useRef(true);

  const loadCatalog = async (force = false) => {
    try {
      const result = await window.gameStore?.getMisterScriptCatalog(force);
      if (!result) throw new Error("Open GameStore on your desktop to manage MiSTer scripts.");
      setCatalog(result.entries);
      setUnavailable(result.unavailable);
      setCatalogError("");
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : String(error));
    }
  };
  const loadDeviceState = async () => {
    setScanning(true);
    setStatus("Comparing the scripts on your device with their repositories…");
    try {
      const result = await window.gameStore?.getMisterScriptsDeviceState();
      if (!result) throw new Error("Open GameStore on your desktop to manage MiSTer scripts.");
      setStates(result.states);
      setUnmanaged(result.unmanaged);
      setStatus(`Connected to ${result.host}`);
      return result.states;
    } catch (error) {
      setStates(null);
      setStatus(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setScanning(false);
    }
  };
  // The device comparison reads the catalog in the main process, so a forced
  // refresh has to land before the comparison starts.
  const refresh = async (force: boolean) => {
    await loadCatalog(force);
    await loadDeviceState();
  };

  useEffect(() => {
    mounted.current = true;
    void refresh(false);
    const stopProgress = window.gameStore?.onMisterScriptProgress((update) =>
      setProgress((current) => ({ ...current, [update.entryId]: update })),
    );
    const stopScan = window.gameStore?.onMisterScriptsScanProgress((update) => setStatus(update.message));
    return () => {
      mounted.current = false;
      stopProgress?.();
      stopScan?.();
    };
  }, []);

  const install = async (entry: MiSTerScriptEntry) => {
    setBusyId(entry.id);
    try {
      await window.gameStore!.installMisterScript(entry.id);
      return true;
    } catch {
      // The main process already reported the reason on this entry's progress line.
      return false;
    } finally {
      setBusyId(null);
    }
  };
  const installOne = async (entry: MiSTerScriptEntry) => {
    if (await install(entry)) await loadDeviceState();
  };
  const updateAll = async () => {
    if (!catalog || !states) return;
    setUpdatingAll(true);
    for (const entry of catalog) {
      if (!mounted.current) return;
      if (states[entry.id]?.status === "update-available") await install(entry);
    }
    if (!mounted.current) return;
    setUpdatingAll(false);
    await loadDeviceState();
  };
  const remove = async (entry: MiSTerScriptEntry) => {
    if (!confirm(`Remove ${entry.name} from your device? Its settings and saved data stay where they are.`)) return;
    setBusyId(entry.id);
    try {
      await window.gameStore!.removeMisterScript(entry.id);
      setProgress(({ [entry.id]: _cleared, ...rest }) => rest);
    } catch (error) {
      setProgress((current) => ({
        ...current,
        [entry.id]: { entryId: entry.id, stage: "error", message: error instanceof Error ? error.message : String(error) },
      }));
    } finally {
      setBusyId(null);
    }
    await loadDeviceState();
  };

  const counts = useMemo(() => {
    const result = { installed: 0, updates: 0 };
    for (const state of Object.values(states ?? {})) {
      if (state.status !== "not-installed") result.installed++;
      if (state.status === "update-available") result.updates++;
    }
    return result;
  }, [states]);

  const visible = useMemo(
    () =>
      (catalog ?? []).filter((entry) => {
        const current = states?.[entry.id]?.status;
        if (filter === "all" || !states) return true;
        if (filter === "updates") return current === "update-available";
        if (filter === "installed") return current !== "not-installed";
        return current === "not-installed";
      }),
    [catalog, states, filter],
  );

  const deviceReady = states !== null;
  const working = scanning || busyId !== null || updatingAll;

  return (
    <section className="mister-manager core-cabinet script-page">
      <div className="mister-heading">
        <div>
          <p className="eyebrow">MISTER / SCRIPTS</p>
          <h1>MiSTer Scripts</h1>
          <p>Install the scripts people actually use, and see which ones have moved on in their repository since you installed them.</p>
        </div>
        <button className="export" disabled={working} onClick={() => void refresh(true)}>
          <RefreshCw className={scanning ? "spin" : ""} /> Check for script updates
        </button>
      </div>
      {catalogError && !catalog ? (
        <div className="device-empty">
          <HardDrive />
          <h2>Script catalog unavailable</h2>
          <p>{catalogError}</p>
        </div>
      ) : !catalog ? (
        <p className="device-status"><LoaderCircle className="spin" /> Loading script catalogs…</p>
      ) : (
        <>
          <p className="device-status">
            {deviceReady && !scanning
              ? `${status} · ${counts.installed}/${catalog.length} installed · ${counts.updates ? `${counts.updates} update${counts.updates === 1 ? "" : "s"} available` : "everything current"}`
              : status}
          </p>
          {!deviceReady && !scanning && (
            <div className="device-empty core-cabinet-device-empty">
              <HardDrive />
              <p>Scripts can be browsed without a device, but checking, installing, and updating need your MiSTer configured.</p>
              <button onClick={onOpenSettings}>Open device settings</button>
            </div>
          )}
          {unavailable.map((source) => (
            <p className="core-progress error" key={source.packageId}>{source.name} is unavailable right now: {source.reason}</p>
          ))}
          <div className="core-toolbar">
            <div className="platforms">
              <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>All ({catalog.length})</button>
              {deviceReady && (
                <>
                  <button className={filter === "updates" ? "active" : ""} onClick={() => setFilter("updates")}>Updates ({counts.updates})</button>
                  <button className={filter === "installed" ? "active" : ""} onClick={() => setFilter("installed")}>Installed ({counts.installed})</button>
                  <button className={filter === "not-installed" ? "active" : ""} onClick={() => setFilter("not-installed")}>Not installed ({catalog.length - counts.installed})</button>
                </>
              )}
            </div>
            {counts.updates > 0 && (
              <button className="export" disabled={working} onClick={() => void updateAll()}>
                {updatingAll ? <LoaderCircle className="spin" /> : <ArrowUpCircle />} Update all ({counts.updates})
              </button>
            )}
          </div>
          <div className="core-grid">
            {visible.map((entry) => {
              const state = states?.[entry.id];
              const installed = !!state && state.status !== "not-installed";
              const outdated = state?.status === "update-available";
              const line = progress[entry.id];
              const busy = busyId === entry.id;
              return (
                <section className={outdated ? "core-card script-card outdated" : installed ? "core-card script-card installed" : "core-card script-card"} key={entry.id}>
                  <div className="core-card-head">
                    <b>{entry.name}</b>
                    {outdated ? <span><ArrowUpCircle /> Update</span> : installed && <span><CheckCircle2 /> Current</span>}
                  </div>
                  <p className="core-category">{entry.author}</p>
                  <p>{entry.description}</p>
                  <p className="script-meta">
                    {entry.primaryPath.slice("Scripts/".length)} · {formatBytes(entry.totalBytes)}
                    {entry.fileCount > 1 && ` · ${entry.fileCount} files`}
                    {outdated && ` · ${state.outdatedFiles} changed upstream`}
                  </p>
                  {line && (
                    <p className={`core-progress ${line.stage}`}>
                      {line.stage === "error" || line.stage === "done" ? line.message : (<><LoaderCircle className="spin" /> {line.message}</>)}
                    </p>
                  )}
                  <div className="script-actions">
                    {(!installed || outdated) && (
                      <button disabled={working || !deviceReady} onClick={() => void installOne(entry)}>
                        {busy ? (<><LoaderCircle className="spin" /> Working…</>) : outdated ? (<><ArrowUpCircle /> Update</>) : (<><Download /> Install</>)}
                      </button>
                    )}
                    {installed && (
                      <button className="quiet" disabled={working} title="Remove this script from the device" onClick={() => void remove(entry)}>
                        <Trash2 /> Remove
                      </button>
                    )}
                    <button className="quiet" title="Open this script's repository" onClick={() => void window.gameStore?.openExternal(entry.repoUrl)}>
                      <ExternalLink /> Repository
                    </button>
                  </div>
                </section>
              );
            })}
            {!visible.length && <p className="core-empty">No scripts match this filter.</p>}
          </div>
          {deviceReady && unmanaged.length > 0 && (
            <div className="script-unmanaged">
              <h2>Also on your device</h2>
              <p>These scripts are in your Scripts folder but come from a source GameStore doesn't track, so they are listed and left alone.</p>
              <ul>{unmanaged.map((name) => <li key={name}>{name}</li>)}</ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
