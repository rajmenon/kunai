import React, { useEffect, useMemo, useState } from "react";
import {
  X,
  Link2,
  Unlink,
  Check,
  Settings,
  ShieldCheck,
  FolderOpen,
  Sparkles,
  Loader2,
  MousePointerClick,
} from "lucide-react";
import type { EditorSettings, FileAssociationStatus } from "../../types/editor";
import {
  getFileAssociationStatus,
  registerFileAssociations,
  unregisterFileAssociations,
} from "../../services/bridge";

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: EditorSettings;
  onUpdateSettings: (patch: Partial<EditorSettings>) => void;
  onLoadDemoWorkspace: () => void;
  isTauri: boolean;
  onToast: (
    title: string,
    detail?: string,
    kind?: "info" | "success" | "error" | "warning"
  ) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  onLoadDemoWorkspace,
  isTauri,
  onToast,
}) => {
  const [assocStatus, setAssocStatus] = useState<FileAssociationStatus | null>(null);
  const [selectedExts, setSelectedExts] = useState<Set<string>>(new Set());
  const [includeContextMenu, setIncludeContextMenu] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    kind: "success" | "info" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setStatusBanner(null);
    void getFileAssociationStatus()
      .then((status) => {
        if (cancelled) return;
        setAssocStatus(status);
        setIncludeContextMenu(status.context_menu_linked || true);
        const alreadyLinked = status.extensions
          .filter((e) => e.linked)
          .map((e) => e.extension);
        // Pre-select linked items, or default to Documents & Data if none linked yet
        if (alreadyLinked.length > 0) {
          setSelectedExts(new Set(alreadyLinked));
        } else {
          setSelectedExts(
            new Set(
              status.extensions
                .filter((e) => e.group === "Documents & Data")
                .map((e) => e.extension)
            )
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onToast(
            "Could not query file associations",
            err instanceof Error ? err.message : String(err),
            "error"
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen, onClose, onToast]);

  const grouped = useMemo(() => {
    if (!assocStatus) return [];
    const map = new Map<string, FileAssociationStatus["extensions"]>();
    for (const item of assocStatus.extensions) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [assocStatus]);

  if (!isOpen) return null;

  const toggleExt = (ext: string) => {
    setSelectedExts((prev) => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const toggleGroup = (exts: string[]) => {
    setSelectedExts((prev) => {
      const next = new Set(prev);
      const allSelected = exts.every((e) => next.has(e));
      for (const e of exts) {
        if (allSelected) next.delete(e);
        else next.add(e);
      }
      return next;
    });
  };

  const handleLinkSelected = async () => {
    const list = Array.from(selectedExts);
    if (list.length === 0 && !includeContextMenu) {
      onToast("Nothing selected", "Choose at least one file type or context menu.", "warning");
      return;
    }
    setSaving(true);
    setStatusBanner(null);
    try {
      const updated = await registerFileAssociations(list, includeContextMenu);
      setAssocStatus(updated);
      const msg = `Linked ${list.length} extension${list.length === 1 ? "" : "s"}${
        includeContextMenu ? ' + Explorer "Open with Kunai"' : ""
      } (per-user HKCU).`;
      setStatusBanner({ kind: "success", text: msg });
      onToast("File types linked to Kunai", msg, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner({ kind: "error", text: msg });
      onToast("Could not link file types", msg, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleUnlinkAll = async () => {
    if (!assocStatus) return;
    const allExts = assocStatus.extensions.map((e) => e.extension);
    setSaving(true);
    setStatusBanner(null);
    try {
      const updated = await unregisterFileAssociations(allExts, true);
      setAssocStatus(updated);
      setSelectedExts(new Set());
      const msg = "Unlinked Kunai associations and restored previous per-user defaults.";
      setStatusBanner({ kind: "info", text: msg });
      onToast("Unlinked Kunai file associations", msg, "info");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner({ kind: "error", text: msg });
      onToast("Unlink failed", msg, "error");
    } finally {
      setSaving(false);
    }
  };

  const linkedCount = assocStatus?.extensions.filter((e) => e.linked).length ?? 0;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        background: "rgba(5, 8, 15, 0.65)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Kunai Settings & File Associations"
        style={{
          width: "100%",
          maxWidth: 660,
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-elevated)",
          border: "1px solid var(--border-strong)",
          borderRadius: 10,
          boxShadow: "var(--shadow-lg)",
          overflow: "hidden",
          color: "var(--text-primary)",
          fontFamily: "var(--font-sans)",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-secondary)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Settings size={15} style={{ color: "var(--accent)" }} />
            <span style={{ fontWeight: 600, fontSize: 13.5 }}>
              Kunai Settings — Startup &amp; Native File Associations
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Settings"
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              padding: 4,
              borderRadius: 4,
              display: "inline-flex",
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 18 }}>
          {/* Section 1: Startup & Preview Behavior */}
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={sectionHeaderStyle}>Startup &amp; Workspace Behavior</div>

            <label style={toggleRowStyle}>
              <div>
                <div style={{ fontWeight: 500, fontSize: 12.5 }}>Open Demo Workspace on Startup</div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  Off by default on desktop. Turn off to open cleanly or restore your last real folder.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.openDemoOnStartup}
                onChange={(e) => onUpdateSettings({ openDemoOnStartup: e.target.checked })}
                style={{ width: 16, height: 16, accentColor: "var(--accent)", cursor: "pointer" }}
              />
            </label>

            <label style={toggleRowStyle}>
              <div>
                <div style={{ fontWeight: 500, fontSize: 12.5 }}>
                  Restore Previous Files &amp; Temp Buffers on Startup
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  Remembers open files, unsaved edits, and temporary/untitled buffers across restarts.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.restorePreviousSession}
                onChange={(e) => onUpdateSettings({ restorePreviousSession: e.target.checked })}
                style={{ width: 16, height: 16, accentColor: "var(--accent)", cursor: "pointer" }}
              />
            </label>

            <label style={toggleRowStyle}>
              <div>
                <div style={{ fontWeight: 500, fontSize: 12.5 }}>Remember Last Opened Folder</div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  Automatically reopen your last workspace folder lazily (zero recursive stall).
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.rememberLastWorkspace}
                onChange={(e) => onUpdateSettings({ rememberLastWorkspace: e.target.checked })}
                style={{ width: 16, height: 16, accentColor: "var(--accent)", cursor: "pointer" }}
              />
            </label>

            <label style={toggleRowStyle}>
              <div>
                <div style={{ fontWeight: 500, fontSize: 12.5 }}>
                  Always Open Safe Formats in Preview (Ctrl+Alt+P)
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  Opens Markdown, JSON, YAML, TOML, XML, CSS, SQL, and CSV in pretty-printed preview.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.alwaysOpenInPreview}
                onChange={(e) => onUpdateSettings({ alwaysOpenInPreview: e.target.checked })}
                style={{ width: 16, height: 16, accentColor: "var(--accent)", cursor: "pointer" }}
              />
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                onClick={() => {
                  onLoadDemoWorkspace();
                  onClose();
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "5px 10px",
                  borderRadius: 5,
                  border: "1px solid var(--border)",
                  background: "var(--bg-secondary)",
                  color: "var(--text-secondary)",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                <Sparkles size={12} />
                <span>Load Demo Workspace Now</span>
              </button>
            </div>
          </section>

          {/* Section 2: Native Windows File Type Linking */}
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div style={sectionHeaderStyle}>Link Native Supported File Types (Windows)</div>
              <span
                style={{
                  fontSize: 11,
                  fontFamily: "var(--font-mono)",
                  color: linkedCount > 0 ? "var(--success)" : "var(--text-muted)",
                }}
              >
                {linkedCount} linked
              </span>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "8px 10px",
                borderRadius: 6,
                background: "var(--bg-secondary)",
                border: "1px solid var(--border-subtle)",
                fontSize: 11.5,
                color: "var(--text-secondary)",
              }}
            >
              <ShieldCheck size={14} style={{ color: "var(--success)", flexShrink: 0, marginTop: 1 }} />
              <div>
                Registers per-user associations under{" "}
                <code style={{ fontFamily: "var(--font-mono)" }}>HKCU\Software\Classes</code> (no
                Administrator prompt needed) and backs up prior defaults so unlinking restores cleanly.
                {!isTauri && (
                  <div style={{ color: "var(--warning)", marginTop: 4 }}>
                    Run the native desktop <code>kunai.exe</code> to apply Windows registry associations.
                  </div>
                )}
              </div>
            </div>

            {loading ? (
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: 16, color: "var(--text-muted)", fontSize: 12 }}>
                <Loader2 size={14} className="kunai-spin" />
                <span>Checking current file associations…</span>
              </div>
            ) : (
              <>
                <label style={toggleRowStyle}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <MousePointerClick size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />
                    <div>
                      <div style={{ fontWeight: 500, fontSize: 12.5 }}>
                        Add &ldquo;Open with Kunai&rdquo; to Explorer Right-Click Menu
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                        Works on any file or folder in Windows File Explorer
                        {assocStatus?.context_menu_linked ? " (currently active)" : ""}.
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={includeContextMenu}
                    onChange={(e) => setIncludeContextMenu(e.target.checked)}
                    style={{ width: 16, height: 16, accentColor: "var(--accent)", cursor: "pointer" }}
                  />
                </label>

                {grouped.map(([groupName, items]) => {
                  const groupExts = items.map((i) => i.extension);
                  const allSelected = groupExts.every((e) => selectedExts.has(e));
                  return (
                    <div
                      key={groupName}
                      style={{
                        border: "1px solid var(--border-subtle)",
                        borderRadius: 6,
                        padding: 10,
                        background: "var(--bg-primary)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          marginBottom: 8,
                        }}
                      >
                        <span style={{ fontSize: 12, fontWeight: 600 }}>{groupName}</span>
                        <button
                          type="button"
                          onClick={() => toggleGroup(groupExts)}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "var(--accent)",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          {allSelected ? "Deselect group" : "Select all"}
                        </button>
                      </div>

                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {items.map((item) => {
                          const isSelected = selectedExts.has(item.extension);
                          return (
                            <button
                              key={item.extension}
                              type="button"
                              title={`${item.description}${item.linked ? " (currently linked to Kunai)" : ""}`}
                              onClick={() => toggleExt(item.extension)}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                padding: "3px 8px",
                                borderRadius: 5,
                                fontFamily: "var(--font-mono)",
                                fontSize: 11.5,
                                cursor: "pointer",
                                border: isSelected
                                  ? "1px solid var(--accent)"
                                  : "1px solid var(--border)",
                                background: isSelected
                                  ? "var(--accent-soft)"
                                  : "var(--bg-secondary)",
                                color: isSelected ? "var(--accent)" : "var(--text-secondary)",
                              }}
                            >
                              {isSelected && <Check size={11} />}
                              <span>.{item.extension}</span>
                              {item.linked && (
                                <span
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: "50%",
                                    background: "var(--success)",
                                  }}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </section>
        </div>

        {/* Inline Confirmation Banner */}
        {statusBanner && (
          <div
            role="status"
            style={{
              padding: "8px 16px",
              fontSize: 12,
              fontWeight: 500,
              display: "flex",
              alignItems: "center",
              gap: 8,
              borderTop: "1px solid var(--border)",
              background:
                statusBanner.kind === "success"
                  ? "rgba(34, 197, 94, 0.14)"
                  : statusBanner.kind === "error"
                    ? "rgba(239, 68, 68, 0.14)"
                    : "var(--accent-soft)",
              color:
                statusBanner.kind === "success"
                  ? "var(--success)"
                  : statusBanner.kind === "error"
                    ? "var(--danger)"
                    : "var(--accent)",
            }}
          >
            <Check size={14} style={{ flexShrink: 0 }} />
            <span>{statusBanner.text}</span>
          </div>
        )}

        {/* Footer Actions */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "10px 16px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-secondary)",
            gap: 8,
          }}
        >
          <button
            type="button"
            disabled={!isTauri || saving}
            onClick={() => void handleUnlinkAll()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 11px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "var(--text-secondary)",
              fontSize: 12,
              cursor: !isTauri || saving ? "not-allowed" : "pointer",
              opacity: !isTauri || saving ? 0.5 : 1,
            }}
          >
            <Unlink size={13} />
            <span>Unlink All</span>
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: "6px 12px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--text-secondary)",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              Close
            </button>
            <button
              type="button"
              disabled={!isTauri || saving}
              onClick={() => void handleLinkSelected()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 14px",
                borderRadius: 6,
                border: "1px solid var(--accent)",
                background: "var(--accent)",
                color: "#ffffff",
                fontWeight: 600,
                fontSize: 12,
                cursor: !isTauri || saving ? "not-allowed" : "pointer",
                opacity: !isTauri || saving ? 0.55 : 1,
              }}
            >
              {saving ? <Loader2 size={13} className="kunai-spin" /> : <Link2 size={13} />}
              <span>
                Link Selected ({selectedExts.size})
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const sectionHeaderStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  color: "var(--text-muted)",
};

const toggleRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  padding: "9px 11px",
  borderRadius: 6,
  border: "1px solid var(--border-subtle)",
  background: "var(--bg-primary)",
  cursor: "pointer",
};

export const EmptyWorkspaceHintIcon = FolderOpen;
