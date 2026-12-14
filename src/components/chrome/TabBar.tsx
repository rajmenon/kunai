import React, { useEffect, useRef, useState } from "react";
import { Plus, X, Pin, Sparkles, Eye, ShieldAlert, Columns2, Copy, FolderOpen } from "lucide-react";
import type { LanguageId, TabBarProps } from "../../types/editor";

const LANG_META: Record<LanguageId, { color: string; badge: string }> = {
  typescript: { color: "#3178c6", badge: "TS" },
  javascript: { color: "#f7df1e", badge: "JS" },
  rust: { color: "#f97316", badge: "RS" },
  python: { color: "#3b82f6", badge: "PY" },
  json: { color: "#fbbf24", badge: "{}" },
  yaml: { color: "#c084fc", badge: "YML" },
  toml: { color: "#38bdf8", badge: "TML" },
  xml: { color: "#fb923c", badge: "XML" },
  html: { color: "#f43f5e", badge: "HTM" },
  css: { color: "#06b6d4", badge: "CSS" },
  sql: { color: "#4ade80", badge: "SQL" },
  markdown: { color: "#60a5fa", badge: "MD" },
  csv: { color: "#22c55e", badge: "CSV" },
  cpp: { color: "#6366f1", badge: "C++" },
  java: { color: "#ef4444", badge: "JAV" },
  go: { color: "#22d3ee", badge: "GO" },
  php: { color: "#a855f7", badge: "PHP" },
  shell: { color: "#34d399", badge: "SH" },
  pdf: { color: "#f43f5e", badge: "PDF" },
  plaintext: { color: "#94a3b8", badge: "TXT" },
};

export const TabBar: React.FC<TabBarProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseTabsToLeft,
  onCloseAllTabs,
  onCopyTabPath,
  onDragFileOut,
  onRevealInExplorer,
  onPinTab,
  onNewTab,
  onFormatActive,
  onTogglePreview,
  splitMode,
  canPreviewActive,
  previewBlockedReason,
}) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const suppressTabClickRef = useRef<boolean>(false);

  const beginTabFileDrag = (
    e: React.MouseEvent,
    tab: { path: string | null; title: string; content: string; isBinary?: boolean }
  ) => {
    if (e.button !== 0 || !onDragFileOut) return;
    // Ignore clicks on Pin / Close buttons inside the tab
    if ((e.target as HTMLElement).closest("button")) return;
    if (tab.path?.startsWith("demo://")) return;
    if (!tab.path && tab.isBinary) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;

    const onMove = (ev: MouseEvent) => {
      if (started) return;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 8) {
        started = true;
        suppressTabClickRef.current = true;
        cleanup();
        onDragFileOut({
          path: tab.path,
          tempName: tab.path ? undefined : tab.title,
          tempContent: tab.path ? undefined : tab.content,
        });
        window.setTimeout(() => {
          suppressTabClickRef.current = false;
        }, 250);
      }
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  useEffect(() => {
    if (!contextMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    const onScroll = () => setContextMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [contextMenu]);

  const sortedTabs = [...tabs].sort((a, b) => {
    if (a.isPinned && !b.isPinned) return -1;
    if (!a.isPinned && b.isPinned) return 1;
    return 0;
  });

  const isPreviewOpen = splitMode === "preview" || splitMode === "preview-only";

  return (
    <div
      className="kunai-tabbar"
      style={{
        height: 34,
        minHeight: 34,
        display: "flex",
        alignItems: "stretch",
        justifyContent: "space-between",
        background: "var(--bg-secondary)",
        borderBottom: "1px solid var(--border)",
        userSelect: "none",
        fontFamily: "var(--font-sans)",
        fontSize: 12,
      }}
    >
      {/* Scrollable Tabs Strip */}
      <div
        role="tablist"
        style={{
          display: "flex",
          alignItems: "stretch",
          overflowX: "auto",
          overflowY: "hidden",
          flex: 1,
          minWidth: 0,
          scrollbarWidth: "none",
        }}
      >
        {sortedTabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isHovered = hoveredId === tab.id;
          const meta = LANG_META[tab.language] ?? LANG_META.plaintext;
          const hasError = tab.validation && !tab.validation.valid;

          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              title={
                tab.path && !tab.path.startsWith("demo://")
                  ? `${tab.path}\nDrag tab to attach file to email or another app`
                  : tab.title
              }
              onMouseDown={(e) => beginTabFileDrag(e, tab)}
              onClick={() => {
                if (suppressTabClickRef.current) return;
                onSelectTab(tab.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                const maxX = Math.max(8, window.innerWidth - 220);
                const maxY = Math.max(8, window.innerHeight - 250);
                setContextMenu({
                  tabId: tab.id,
                  x: Math.min(e.clientX, maxX),
                  y: Math.min(e.clientY, maxY),
                });
              }}
              onMouseEnter={() => setHoveredId(tab.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === tab.id ? null : prev))}
              onAuxClick={(e) => {
                if (e.button === 1 && !tab.isPinned) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              onDoubleClick={() => onPinTab(tab.id)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "0 10px",
                minWidth: 96,
                maxWidth: 210,
                cursor: "pointer",
                position: "relative",
                background: isActive
                  ? "var(--bg-primary)"
                  : isHovered
                    ? "var(--bg-hover)"
                    : "transparent",
                color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                borderRight: "1px solid var(--border-subtle)",
                boxShadow: isActive ? "inset 0 2px 0 0 var(--accent)" : "none",
                transition: "background 100ms ease, color 100ms ease",
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 9,
                  fontWeight: 700,
                  color: meta.color,
                  letterSpacing: "-0.02em",
                  minWidth: 18,
                  textAlign: "center",
                  flexShrink: 0,
                }}
              >
                {meta.badge}
              </span>

              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontWeight: isActive ? 500 : 400,
                  color: hasError ? "var(--danger)" : undefined,
                  flex: 1,
                }}
              >
                {tab.title}
              </span>

              {(tab.isPinned || isHovered) && (
                <button
                  type="button"
                  title={tab.isPinned ? "Unpin Tab" : "Pin Tab"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPinTab(tab.id);
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 16,
                    height: 16,
                    borderRadius: 3,
                    border: "none",
                    background: "transparent",
                    color: tab.isPinned ? "var(--accent)" : "var(--text-muted)",
                    cursor: "pointer",
                    padding: 0,
                    flexShrink: 0,
                  }}
                >
                  <Pin size={10} />
                </button>
              )}

              <button
                type="button"
                title={tab.isDirty ? "Unsaved changes — click to close" : "Close Tab (Ctrl+W)"}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  border: "none",
                  background: isHovered ? "var(--bg-active)" : "transparent",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  padding: 0,
                  flexShrink: 0,
                }}
              >
                {tab.isDirty && !isHovered ? (
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: "50%",
                      background: "var(--warning)",
                    }}
                  />
                ) : (
                  <X size={11} style={{ opacity: isActive || isHovered ? 0.9 : 0.45 }} />
                )}
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewTab}
          title="New Untitled Tab (Ctrl+N)"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 30,
            border: "none",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Right quick actions: Format & Preview / Side-by-Side */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: "0 8px",
          borderLeft: "1px solid var(--border-subtle)",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={onFormatActive}
          title="Format Document (Shift+Alt+F)"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            height: 22,
            padding: "0 7px",
            borderRadius: 4,
            border: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
            color: "var(--text-secondary)",
            fontSize: 11,
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          <Sparkles size={11} style={{ color: "var(--accent)" }} />
          <span>Format</span>
        </button>

        <button
          type="button"
          onClick={onTogglePreview}
          title={
            canPreviewActive
              ? "Toggle Preview & Markup Side-by-Side (Ctrl+Shift+V)"
              : previewBlockedReason ?? "Preview blocked for executable/scriptable files"
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            height: 22,
            padding: "0 7px",
            borderRadius: 4,
            border: !canPreviewActive
              ? "1px solid var(--border-subtle)"
              : isPreviewOpen
                ? "1px solid var(--accent-border)"
                : "1px solid var(--border-subtle)",
            background: !canPreviewActive
              ? "var(--bg-tertiary)"
              : isPreviewOpen
                ? "var(--accent-soft)"
                : "var(--bg-elevated)",
            color: !canPreviewActive
              ? "var(--warning)"
              : isPreviewOpen
                ? "var(--accent)"
                : "var(--text-secondary)",
            opacity: !canPreviewActive ? 0.78 : 1,
            fontSize: 11,
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          {!canPreviewActive ? (
            <ShieldAlert size={11} />
          ) : splitMode === "preview-only" ? (
            <Columns2 size={11} />
          ) : (
            <Eye size={11} />
          )}
          <span>
            {!canPreviewActive
              ? "No Preview"
              : splitMode === "preview-only"
                ? "Side-by-Side"
                : "Preview"}
          </span>
        </button>
      </div>
      {/* Right-Click Tab Context Menu */}
      {contextMenu && (() => {
        const targetIdx = sortedTabs.findIndex((t) => t.id === contextMenu.tabId);
        const targetTab = targetIdx >= 0 ? sortedTabs[targetIdx] : null;
        if (!targetTab) return null;

        const hasCloseableOthers = sortedTabs.some(
          (t) => t.id !== targetTab.id && !t.isPinned
        );
        const hasCloseableRight = sortedTabs
          .slice(targetIdx + 1)
          .some((t) => !t.isPinned);
        const hasCloseableLeft = sortedTabs
          .slice(0, targetIdx)
          .some((t) => !t.isPinned);
        const hasAnyCloseable = sortedTabs.some((t) => !t.isPinned);

        const menuItemStyle = (disabled = false): React.CSSProperties => ({
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "6px 10px",
          borderRadius: 5,
          border: "none",
          background: "transparent",
          color: disabled ? "var(--text-muted)" : "var(--text-primary)",
          opacity: disabled ? 0.45 : 1,
          fontSize: 12,
          fontFamily: "var(--font-sans)",
          cursor: disabled ? "default" : "pointer",
          textAlign: "left",
        });

        const hoverOn = (e: React.MouseEvent<HTMLButtonElement>, disabled = false) => {
          if (!disabled) e.currentTarget.style.background = "var(--bg-hover)";
        };
        const hoverOff = (e: React.MouseEvent<HTMLButtonElement>) => {
          e.currentTarget.style.background = "transparent";
        };

        return (
          <div
            ref={menuRef}
            role="menu"
            style={{
              position: "fixed",
              left: contextMenu.x,
              top: contextMenu.y,
              minWidth: 205,
              padding: 4,
              borderRadius: 8,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-strong)",
              boxShadow: "var(--shadow-lg)",
              zIndex: 220,
              display: "flex",
              flexDirection: "column",
              gap: 1,
            }}
          >
            <button
              type="button"
              role="menuitem"
              disabled={targetTab.isPinned}
              style={menuItemStyle(targetTab.isPinned)}
              onMouseEnter={(e) => hoverOn(e, targetTab.isPinned)}
              onMouseLeave={hoverOff}
              onClick={() => {
                setContextMenu(null);
                onCloseTab(targetTab.id);
              }}
            >
              <span>Close</span>
              <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                Ctrl+W
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={!hasCloseableOthers}
              style={menuItemStyle(!hasCloseableOthers)}
              onMouseEnter={(e) => hoverOn(e, !hasCloseableOthers)}
              onMouseLeave={hoverOff}
              onClick={() => {
                setContextMenu(null);
                onCloseOtherTabs(targetTab.id);
              }}
            >
              <span>Close Other Tabs</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={!hasCloseableRight}
              style={menuItemStyle(!hasCloseableRight)}
              onMouseEnter={(e) => hoverOn(e, !hasCloseableRight)}
              onMouseLeave={hoverOff}
              onClick={() => {
                setContextMenu(null);
                onCloseTabsToRight(targetTab.id);
              }}
            >
              <span>Close Tabs to the Right</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={!hasCloseableLeft}
              style={menuItemStyle(!hasCloseableLeft)}
              onMouseEnter={(e) => hoverOn(e, !hasCloseableLeft)}
              onMouseLeave={hoverOff}
              onClick={() => {
                setContextMenu(null);
                onCloseTabsToLeft(targetTab.id);
              }}
            >
              <span>Close Tabs to the Left</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={!hasAnyCloseable}
              style={menuItemStyle(!hasAnyCloseable)}
              onMouseEnter={(e) => hoverOn(e, !hasAnyCloseable)}
              onMouseLeave={hoverOff}
              onClick={() => {
                setContextMenu(null);
                onCloseAllTabs();
              }}
            >
              <span>Close All Tabs</span>
            </button>

            <div style={{ height: 1, background: "var(--border-subtle)", margin: "3px 4px" }} />

            <button
              type="button"
              role="menuitem"
              style={menuItemStyle(false)}
              onMouseEnter={(e) => hoverOn(e, false)}
              onMouseLeave={hoverOff}
              onClick={() => {
                setContextMenu(null);
                onPinTab(targetTab.id);
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Pin size={11} />
                <span>{targetTab.isPinned ? "Unpin Tab" : "Pin Tab"}</span>
              </span>
            </button>

            {targetTab.path && !targetTab.path.startsWith("demo://") && onRevealInExplorer && (
              <button
                type="button"
                role="menuitem"
                style={menuItemStyle(false)}
                onMouseEnter={(e) => hoverOn(e, false)}
                onMouseLeave={hoverOff}
                onClick={() => {
                  setContextMenu(null);
                  if (targetTab.path) onRevealInExplorer(targetTab.path);
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <FolderOpen size={11} />
                  <span>Reveal in File Explorer</span>
                </span>
              </button>
            )}

            {targetTab.path && onCopyTabPath && (
              <button
                type="button"
                role="menuitem"
                style={menuItemStyle(false)}
                onMouseEnter={(e) => hoverOn(e, false)}
                onMouseLeave={hoverOff}
                onClick={() => {
                  setContextMenu(null);
                  if (targetTab.path) onCopyTabPath(targetTab.path);
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Copy size={11} />
                  <span>Copy Path</span>
                </span>
              </button>
            )}
          </div>
        );
      })()}
    </div>
  );
};

export default TabBar;
