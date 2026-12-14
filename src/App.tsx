import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import type {
  CommandItem,
  CursorInfo,
  DocStats,
  EditorHandle,
  EditorSettings,
  EditorTab,
  EncodingName,
  LanguageId,
  LineEnding,
  PaletteMode,
  PersistedSession,
  PersistedTab,
  QuickOpenFileItem,
  RecentFileEntry,
  SearchMatch,
  SidebarView,
  SplitMode,
  ThemeId,
  ToastMessage,
  TreeNode,
} from "./types/editor";
import {
  cancelWorkspaceSearch,
  computeDiff,
  computeStats,
  convertFormat,
  createFsEntry,
  deleteFsEntry,
  formatDocument,
  getDemoWorkspaceInfo,
  getLaunchArgs,
  isPdfPath,
  isTauriRuntime,
  listDirChildren,
  listWorkspaceFilesQuick,
  loadPersistedSession,
  openMiniBrowser,
  pickOpenFile,
  pickOpenFolder,
  pickSaveAsPath,
  queryJson,
  readBinaryFile,
  readFileSmart,
  revealInExplorer,
  savePersistedSession,
  searchWorkspace,
  startFileDrag,
  transformText,
  triggerBrowserDownload,
  validateDocument,
  writeFileSmart,
} from "./services/bridge";
import {
  detectLanguageFromPath,
  isValidatableLanguage,
  THEME_OPTIONS,
} from "./services/languages";
import { DEMO_WORKSPACE_ROOT, SAMPLE_FILES } from "./services/sampleFiles";
import { isSafeToPreview } from "./utils/previewSecurity";
import { EditorPane } from "./components/editor/EditorPane";
import { TitleBar } from "./components/chrome/TitleBar";
import { TabBar } from "./components/chrome/TabBar";
import { StatusBar } from "./components/chrome/StatusBar";
import { Sidebar } from "./components/panels/Sidebar";
import { CommandPalette } from "./components/overlays/CommandPalette";
import { SettingsModal } from "./components/overlays/SettingsModal";
import { FormatPreview } from "./components/previews/FormatPreview";
import { PdfViewer } from "./components/previews/PdfViewer";
import { HtmlBrowserPane } from "./components/previews/HtmlBrowserPane";
import { uint8ArrayToBase64 } from "./utils/samplePdf";
import { printMarkdownDocument, printTextDocument } from "./utils/print";

const SETTINGS_STORAGE_KEY = "kunai-settings-v1";
const LAST_WORKSPACE_KEY = "kunai-last-workspace-v1";

function getDefaultSettings(): EditorSettings {
  return {
    theme: "zed-dark",
    fontSize: 13.5,
    tabSize: 2,
    useTabs: false,
    wordWrap: false,
    showMinimap: true,
    showLineNumbers: true,
    alwaysOpenInPreview: false,
    // Off by default on desktop Tauri app; on in standalone web browser preview
    openDemoOnStartup: !isTauriRuntime(),
    rememberLastWorkspace: true,
    restorePreviousSession: true,
  };
}

function loadSavedSettings(): EditorSettings {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<EditorSettings>;
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

function loadLastWorkspace(): { root: string; name: string } | null {
  try {
    const raw = localStorage.getItem(LAST_WORKSPACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { root?: string; name?: string };
    if (parsed.root && !parsed.root.startsWith("demo://")) {
      return { root: parsed.root, name: parsed.name || parsed.root };
    }
    return null;
  } catch {
    return null;
  }
}

function saveLastWorkspace(root: string | null, name: string): void {
  try {
    if (!root || root.startsWith("demo://")) return;
    localStorage.setItem(LAST_WORKSPACE_KEY, JSON.stringify({ root, name }));
  } catch {
    // ignore storage errors
  }
}

function spliceDirChildren(
  nodes: TreeNode[],
  targetPath: string,
  children: TreeNode[]
): TreeNode[] {
  return nodes.map((node) => {
    if (node.path === targetPath) {
      return { ...node, children };
    }
    if (node.is_dir && node.children && node.children.length > 0) {
      return { ...node, children: spliceDirChildren(node.children, targetPath, children) };
    }
    return node;
  });
}

function makeTabId(): string {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createInitialTabs(): EditorTab[] {
  const starterNames = [
    "welcome.md",
    "config.json",
    "engine.rs",
    "docker-compose.yaml",
    "Cargo.toml",
  ];
  const chosen = starterNames
    .map((n) => SAMPLE_FILES.find((f) => f.name === n))
    .filter((f): f is (typeof SAMPLE_FILES)[number] => Boolean(f));

  return chosen.map((file, idx) => ({
    id: `starter-${idx}-${file.name}`,
    title: file.name,
    path: file.path,
    content: file.content,
    savedContent: file.content,
    language: detectLanguageFromPath(file.name),
    encoding: "UTF-8",
    lineEnding: "LF",
    isDirty: false,
    isPinned: idx === 0,
    cursorLine: 1,
    cursorCol: 1,
    cursorCount: 1,
    selectionLength: 0,
  }));
}

function flattenTreeFiles(
  nodes: TreeNode[],
  rootPath: string | null,
  openPaths: Set<string>
): QuickOpenFileItem[] {
  const out: QuickOpenFileItem[] = [];
  const normRoot = rootPath ? rootPath.replace(/\\/g, "/").replace(/\/$/, "") : "";

  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.is_dir) {
        if (node.children) walk(node.children);
      } else {
        const normPath = node.path.replace(/\\/g, "/");
        const relativePath =
          normRoot && normPath.startsWith(normRoot + "/")
            ? normPath.slice(normRoot.length + 1)
            : node.name;
        out.push({
          path: node.path,
          name: node.name,
          relativePath,
          extension: node.extension,
          isOpen: openPaths.has(node.path),
        });
      }
    }
  };
  walk(nodes);
  return out;
}

export default function App() {
  const inTauri = useMemo(() => isTauriRuntime(), []);
  const demoInfo = useMemo(() => getDemoWorkspaceInfo(), []);
  const initialSettings = useMemo(() => loadSavedSettings(), []);
  const initialLastWorkspace = useMemo(
    () => (initialSettings.rememberLastWorkspace ? loadLastWorkspace() : null),
    [initialSettings.rememberLastWorkspace]
  );

  const [settings, setSettings] = useState<EditorSettings>(initialSettings);
  const [tabs, setTabs] = useState<EditorTab[]>(() =>
    initialSettings.openDemoOnStartup ? createInitialTabs() : []
  );
  const [activeTabId, setActiveTabId] = useState<string>(() =>
    initialSettings.openDemoOnStartup ? (createInitialTabs()[0]?.id ?? "") : ""
  );

  const effectiveActiveTabId = useMemo(() => {
    if (tabs.some((t) => t.id === activeTabId)) return activeTabId;
    return tabs[0]?.id ?? "";
  }, [tabs, activeTabId]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === effectiveActiveTabId) ?? null,
    [tabs, effectiveActiveTabId]
  );

  const activePreviewSecurity = useMemo(() => {
    if (!activeTab) {
      return { allowed: false, reason: "No active file" };
    }
    return isSafeToPreview(activeTab.language, activeTab.path ?? activeTab.title);
  }, [activeTab]);

  const [secondaryTabId, setSecondaryTabId] = useState<string>("");
  const [splitMode, setSplitMode] = useState<SplitMode>("none");
  const [splitRatio, setSplitRatio] = useState<number>(0.48);

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [sidebarView, setSidebarView] = useState<SidebarView>("explorer");
  const [sidebarWidth, setSidebarWidth] = useState<number>(264);

  const [workspaceName, setWorkspaceName] = useState<string>(() => {
    if (initialSettings.openDemoOnStartup) return demoInfo.name;
    if (initialLastWorkspace) return initialLastWorkspace.name;
    return "No Folder";
  });
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(() => {
    if (initialSettings.openDemoOnStartup) return demoInfo.root;
    if (initialLastWorkspace) return initialLastWorkspace.root;
    return null;
  });
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [quickOpenCache, setQuickOpenCache] = useState<QuickOpenFileItem[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>([]);
  const sessionHydratedRef = useRef<boolean>(false);
  const closedTabsRef = useRef<EditorTab[]>([]);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [searchDurationMs, setSearchDurationMs] = useState<number | null>(null);
  const searchReqIdRef = useRef<number>(0);

  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [paletteMode, setPaletteMode] = useState<PaletteMode>("commands");

  const [cursorInfo, setCursorInfo] = useState<CursorInfo>({
    line: 1,
    col: 1,
    cursorCount: 1,
    selectionLength: 0,
    selectionLines: 0,
    selectedText: "",
  });
  const [docStats, setDocStats] = useState<DocStats | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const draggingOutRef = useRef<boolean>(false);

  const editorRef = useRef<EditorHandle>(null);
  const untitledCounterRef = useRef<number>(1);
  const draggingResizeRef = useRef<"sidebar" | "split" | null>(null);
  const workspaceSplitRef = useRef<HTMLDivElement>(null);

  // Sync theme to document root & persist settings
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage quota errors
    }
  }, [settings]);

  const showToast = useCallback(
    (
      title: string,
      detail?: string,
      kind: ToastMessage["kind"] = "info"
    ) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, kind, title, detail }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3400);
    },
    []
  );

  // Enforce preview security + Always Open in Preview whenever active tab or language changes
  useEffect(() => {
    if (!activeTab) {
      setSplitMode((prev) =>
        prev === "preview" || prev === "preview-only" ? "none" : prev
      );
      return;
    }

    const sec = isSafeToPreview(activeTab.language, activeTab.path ?? activeTab.title);
    if (!sec.allowed) {
      // Executable/scriptable files are NEVER previewed
      setSplitMode((prev) =>
        prev === "preview" || prev === "preview-only" ? "none" : prev
      );
      return;
    }

    if (settings.alwaysOpenInPreview) {
      setSplitMode((prev) =>
        prev === "preview" || prev === "diff" ? prev : "preview-only"
      );
    }
  }, [activeTab?.id, activeTab?.language, activeTab?.path, activeTab?.title, settings.alwaysOpenInPreview]);

  // Toggle Always Open in Preview (Ctrl+Alt+P)
  const handleToggleAlwaysOpenInPreview = useCallback(() => {
    setSettings((prev) => {
      const next = !prev.alwaysOpenInPreview;
      if (next) {
        if (activeTab) {
          const sec = isSafeToPreview(
            activeTab.language,
            activeTab.path ?? activeTab.title
          );
          if (sec.allowed) {
            setSplitMode((curr) => (curr === "preview" ? "preview" : "preview-only"));
            showToast(
              "Always Open in Preview: ON",
              "Safe files open in formatted preview (Ctrl+Shift+V for side-by-side)",
              "success"
            );
          } else {
            setSplitMode((curr) =>
              curr === "preview" || curr === "preview-only" ? "none" : curr
            );
            showToast(
              "Always Open in Preview: ON",
              `Current file skipped (${sec.reason ?? "scriptable file"})`,
              "warning"
            );
          }
        } else {
          showToast("Always Open in Preview: ON", undefined, "success");
        }
      } else {
        setSplitMode((curr) => (curr === "preview-only" ? "none" : curr));
        showToast("Always Open in Preview: OFF", "Files open in editor mode", "info");
      }
      return { ...prev, alwaysOpenInPreview: next };
    });
  }, [activeTab, showToast]);

  // Quick keyboard toggle Ctrl+Shift+V (Markup + Preview Side-by-Side)
  const handleToggleSideBySidePreview = useCallback(() => {
    if (!activeTab) return;
    const sec = isSafeToPreview(
      activeTab.language,
      activeTab.path ?? activeTab.title
    );
    if (!sec.allowed) {
      setSplitMode((prev) =>
        prev === "preview" || prev === "preview-only" ? "none" : prev
      );
      showToast(
        "Preview blocked",
        sec.reason ?? "Executable and scriptable files cannot be previewed.",
        "warning"
      );
      return;
    }

    setSplitMode((prev) => {
      if (prev === "preview") {
        return settings.alwaysOpenInPreview ? "preview-only" : "none";
      }
      // From "none", "preview-only", "editor", or "diff" -> Side-by-Side!
      return "preview";
    });
  }, [activeTab, settings.alwaysOpenInPreview, showToast]);

  // Switch between Full Preview ("preview-only") and Side-by-Side ("preview") from FormatPreview header
  const handlePreviewHeaderToggleSideBySide = useCallback(() => {
    if (!activeTab) return;
    const sec = isSafeToPreview(
      activeTab.language,
      activeTab.path ?? activeTab.title
    );
    if (!sec.allowed) {
      setSplitMode("none");
      showToast(
        "Preview blocked",
        sec.reason ?? "Executable and scriptable files cannot be previewed.",
        "warning"
      );
      return;
    }
    setSplitMode((prev) => (prev === "preview-only" ? "preview" : "preview-only"));
  }, [activeTab, showToast]);

  const handleOpenFullPreviewOnly = useCallback(() => {
    if (!activeTab) return;
    const sec = isSafeToPreview(
      activeTab.language,
      activeTab.path ?? activeTab.title
    );
    if (!sec.allowed) {
      setSplitMode((prev) =>
        prev === "preview" || prev === "preview-only" ? "none" : prev
      );
      showToast(
        "Preview blocked",
        sec.reason ?? "Executable and scriptable files cannot be previewed.",
        "warning"
      );
      return;
    }
    setSplitMode("preview-only");
  }, [activeTab, showToast]);

  // Fast shallow root load — NEVER recurses entire folder tree on open
  const refreshTree = useCallback(async () => {
    if (!workspaceRoot) {
      setTree([]);
      setQuickOpenCache(null);
      return;
    }
    try {
      const nodes = await listDirChildren(workspaceRoot);
      setTree(nodes);
      setQuickOpenCache(null);
    } catch (err) {
      showToast(
        "Failed to load workspace folder",
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  }, [workspaceRoot, showToast]);

  // Lazy-load ONLY the clicked subfolder's immediate children
  const handleExpandDirectory = useCallback(
    async (dirPath: string) => {
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const children = await listDirChildren(dirPath);
        setTree((prev) => spliceDirChildren(prev, dirPath, children));
      } catch (err) {
        showToast(
          "Could not read folder",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      } finally {
        setLoadingDirs((prev) => {
          const next = { ...prev };
          delete next[dirPath];
          return next;
        });
      }
    },
    [showToast]
  );

  // Load demo workspace explicitly on demand
  const handleLoadDemoWorkspace = useCallback(() => {
    const starterTabs = createInitialTabs();
    setWorkspaceRoot(demoInfo.root);
    setWorkspaceName(demoInfo.name);
    setTabs(starterTabs);
    setActiveTabId(starterTabs[0]?.id ?? "");
    showToast("Demo workspace loaded", "kunai-demo sample files opened", "info");
  }, [demoInfo, showToast]);

  useEffect(() => {
    void refreshTree();
  }, [refreshTree]);

  // Lazily index Quick Open (Ctrl+P) ONLY when user actually opens Quick Open
  useEffect(() => {
    if (!paletteOpen || paletteMode !== "files" || !workspaceRoot || quickOpenCache !== null) {
      return;
    }
    let cancelled = false;
    void listWorkspaceFilesQuick(workspaceRoot, 2000)
      .then((entries) => {
        if (cancelled) return;
        const openPaths = new Set(
          tabs.map((t) => t.path).filter((p): p is string => Boolean(p))
        );
        setQuickOpenCache(
          entries.map((e) => ({
            path: e.path,
            name: e.name,
            relativePath: e.relative_path,
            extension: e.extension,
            isOpen: openPaths.has(e.path),
          }))
        );
      })
      .catch(() => {
        // fallback to currently loaded tree nodes
      });
    return () => {
      cancelled = true;
    };
  }, [paletteOpen, paletteMode, workspaceRoot, quickOpenCache, tabs]);

  // Live debounced document stats & validation for active tab
  useEffect(() => {
    if (!activeTab || activeTab.isBinary) {
      setDocStats(null);
      return;
    }
    let cancelled = false;
    const tabId = activeTab.id;
    const content = activeTab.content;
    const language = activeTab.language;

    const timer = window.setTimeout(async () => {
      try {
        const stats = await computeStats(content);
        if (!cancelled) setDocStats(stats);
      } catch {
        // ignore stats error
      }

      if (isValidatableLanguage(language)) {
        try {
          const validation = await validateDocument(content, language);
          if (!cancelled) {
            setTabs((prev) =>
              prev.map((t) => (t.id === tabId ? { ...t, validation } : t))
            );
          }
        } catch {
          // ignore validation error
        }
      } else if (activeTab.validation !== undefined) {
        setTabs((prev) =>
          prev.map((t) => (t.id === tabId ? { ...t, validation: undefined } : t))
        );
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeTab?.content, activeTab?.language]);

  const updateTab = useCallback(
    (tabId: string, updater: (tab: EditorTab) => EditorTab) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
    },
    []
  );

  const handleContentChange = useCallback(
    (tabId: string, newContent: string) => {
      updateTab(tabId, (tab) => ({
        ...tab,
        content: newContent,
        isDirty: newContent !== tab.savedContent,
      }));
    },
    [updateTab]
  );

  const handleCursorChange = useCallback(
    (info: CursorInfo) => {
      setCursorInfo(info);
      if (!effectiveActiveTabId) return;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === effectiveActiveTabId
            ? {
                ...t,
                cursorLine: info.line,
                cursorCol: info.col,
                cursorCount: info.cursorCount,
                selectionLength: info.selectionLength,
              }
            : t
        )
      );
    },
    [effectiveActiveTabId]
  );

  const recordRecentEntry = useCallback((entry: RecentFileEntry) => {
    if (entry.path?.startsWith("demo://")) return;
    setRecentFiles((prev) => {
      const filtered = prev.filter((item) => {
        if (entry.path && item.path) return item.path !== entry.path;
        return item.id !== entry.id;
      });
      return [entry, ...filtered].slice(0, 25);
    });
  }, []);

  // Open a file by path (focuses existing tab if already open)
  const handleOpenFileByPath = useCallback(
    async (path: string) => {
      const existing = tabs.find((t) => t.path === path);
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      try {
        if (isPdfPath(path)) {
          const bin = await readBinaryFile(path);
          const newTab: EditorTab = {
            id: makeTabId(),
            title: bin.name,
            path: bin.path,
            content: "",
            savedContent: "",
            language: "pdf",
            encoding: "UTF-8",
            lineEnding: "LF",
            isDirty: false,
            isPinned: false,
            cursorLine: 1,
            cursorCol: 1,
            cursorCount: 1,
            selectionLength: 0,
            isBinary: true,
            binaryBase64: bin.base64,
            sizeBytes: bin.size_bytes,
          };
          setTabs((prev) => [...prev, newTab]);
          setActiveTabId(newTab.id);
          recordRecentEntry({
            id: newTab.id,
            title: newTab.title,
            path: newTab.path,
            language: newTab.language,
            isTemp: false,
            openedAt: Date.now(),
          });
          return;
        }
        const payload = await readFileSmart(path);
        const newTab: EditorTab = {
          id: makeTabId(),
          title: payload.name,
          path: payload.path,
          content: payload.content,
          savedContent: payload.content,
          language: detectLanguageFromPath(payload.name),
          encoding: (payload.encoding as EncodingName) || "UTF-8",
          lineEnding: (payload.line_ending as LineEnding) || "LF",
          isDirty: false,
          isPinned: false,
          cursorLine: 1,
          cursorCol: 1,
          cursorCount: 1,
          selectionLength: 0,
        };
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.id);
        recordRecentEntry({
          id: newTab.id,
          title: newTab.title,
          path: newTab.path,
          language: newTab.language,
          isTemp: false,
          openedAt: Date.now(),
        });
      } catch (err) {
        showToast(
          "Could not open file",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [tabs, showToast, recordRecentEntry]
  );

  const handleOpenFileDialog = useCallback(async () => {
    try {
      const picked = await pickOpenFile();
      if (!picked) return;
      const existing = tabs.find((t) => t.path === picked.payload.path);
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      if (picked.kind === "binary") {
        const bin = picked.payload;
        const newTab: EditorTab = {
          id: makeTabId(),
          title: bin.name,
          path: bin.path,
          content: "",
          savedContent: "",
          language: "pdf",
          encoding: "UTF-8",
          lineEnding: "LF",
          isDirty: false,
          isPinned: false,
          cursorLine: 1,
          cursorCol: 1,
          cursorCount: 1,
          selectionLength: 0,
          isBinary: true,
          binaryBase64: bin.base64,
          sizeBytes: bin.size_bytes,
        };
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.id);
        if (!inTauri) void refreshTree();
        return;
      }
      const payload = picked.payload;
      const newTab: EditorTab = {
        id: makeTabId(),
        title: payload.name,
        path: payload.path,
        content: payload.content,
        savedContent: payload.content,
        language: detectLanguageFromPath(payload.name),
        encoding: (payload.encoding as EncodingName) || "UTF-8",
        lineEnding: (payload.line_ending as LineEnding) || "LF",
        isDirty: false,
        isPinned: false,
        cursorLine: 1,
        cursorCol: 1,
        cursorCount: 1,
        selectionLength: 0,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      if (!inTauri) void refreshTree();
    } catch (err) {
      showToast(
        "Open File failed",
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  }, [tabs, inTauri, refreshTree, showToast]);

  const handleOpenFolderDialog = useCallback(async () => {
    try {
      const picked = await pickOpenFolder();
      if (!picked) {
        if (!inTauri) {
          showToast(
            "Browser Preview Mode",
            "Using built-in kunai-demo workspace. Run desktop app for native folder browsing.",
            "info"
          );
        }
        return;
      }
      setWorkspaceRoot(picked.root);
      setWorkspaceName(picked.name);
      saveLastWorkspace(picked.root, picked.name);
      showToast("Opened folder", picked.name, "success");
    } catch (err) {
      showToast(
        "Open Folder failed",
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  }, [inTauri, showToast]);

  // Restore previous session (real files + unsaved/temp buffers) and CLI launch args on startup
  const startupHydratedRef = useRef(false);
  useEffect(() => {
    if (startupHydratedRef.current) return;
    startupHydratedRef.current = true;

    void (async () => {
      const restoredTabs: EditorTab[] = [];
      let restoredActiveId = "";
      let restoredSecondaryId = "";
      let restoredSplit: SplitMode = "none";

      // 1. Load saved session (previous files, temp buffers, and recent history)
      const saved = await loadPersistedSession();
      if (saved) {
        if (Array.isArray(saved.recentFiles)) {
          setRecentFiles(saved.recentFiles.slice(0, 25));
        }
        if (typeof saved.untitledCounter === "number" && saved.untitledCounter > 1) {
          untitledCounterRef.current = saved.untitledCounter;
        }

        if (initialSettings.restorePreviousSession && !initialSettings.openDemoOnStartup) {
          restoredActiveId = saved.activeTabId || "";
          restoredSecondaryId = saved.secondaryTabId || "";
          restoredSplit = saved.splitMode || "none";

          for (const st of saved.tabs) {
            // Skip demo files during real session restore
            if (st.path?.startsWith("demo://")) continue;

            if (st.path === null) {
              // Restore temp / new scratchpad buffer directly!
              restoredTabs.push({
                id: st.id,
                title: st.title,
                path: null,
                content: st.content ?? "",
                savedContent: "",
                language: st.language,
                encoding: st.encoding || "UTF-8",
                lineEnding: st.lineEnding || "LF",
                isDirty: Boolean(st.content && st.content.length > 0),
                isPinned: st.isPinned,
                cursorLine: st.cursorLine || 1,
                cursorCol: st.cursorCol || 1,
                cursorCount: 1,
                selectionLength: 0,
              });
              continue;
            }

            try {
              if (st.isBinary || isPdfPath(st.path)) {
                const bin = await readBinaryFile(st.path);
                restoredTabs.push({
                  id: st.id,
                  title: bin.name,
                  path: bin.path,
                  content: "",
                  savedContent: "",
                  language: "pdf",
                  encoding: "UTF-8",
                  lineEnding: "LF",
                  isDirty: false,
                  isPinned: st.isPinned,
                  cursorLine: 1,
                  cursorCol: 1,
                  cursorCount: 1,
                  selectionLength: 0,
                  isBinary: true,
                  binaryBase64: bin.base64,
                  sizeBytes: bin.size_bytes,
                });
              } else {
                const payload = await readFileSmart(st.path);
                const hasUnsaved = st.isDirty && typeof st.content === "string";
                restoredTabs.push({
                  id: st.id,
                  title: payload.name,
                  path: payload.path,
                  content: hasUnsaved ? (st.content as string) : payload.content,
                  savedContent: payload.content,
                  language: st.language || detectLanguageFromPath(payload.name),
                  encoding: (payload.encoding as EncodingName) || st.encoding || "UTF-8",
                  lineEnding: (payload.line_ending as LineEnding) || st.lineEnding || "LF",
                  isDirty: hasUnsaved && st.content !== payload.content,
                  isPinned: st.isPinned,
                  cursorLine: st.cursorLine || 1,
                  cursorCol: st.cursorCol || 1,
                  cursorCount: 1,
                  selectionLength: 0,
                });
              }
            } catch {
              // If file was moved/deleted on disk but had unsaved edits, preserve as temp buffer!
              if (st.isDirty && typeof st.content === "string" && st.content.length > 0) {
                restoredTabs.push({
                  id: st.id,
                  title: `${st.title} (recovered)`,
                  path: null,
                  content: st.content,
                  savedContent: "",
                  language: st.language,
                  encoding: st.encoding || "UTF-8",
                  lineEnding: st.lineEnding || "LF",
                  isDirty: true,
                  isPinned: st.isPinned,
                  cursorLine: st.cursorLine || 1,
                  cursorCol: st.cursorCol || 1,
                  cursorCount: 1,
                  selectionLength: 0,
                });
              }
            }
          }
        }
      }

      // 2. Also handle CLI launch args (Explorer double-click or "Open with Kunai")
      const launchTabs: EditorTab[] = [];
      if (inTauri) {
        const targets = await getLaunchArgs();
        if (targets.length > 0) {
          const folderTarget = targets.find((t) => t.is_dir);
          const fileTargets = targets.filter((t) => !t.is_dir);

          if (folderTarget) {
            const name = folderTarget.path.replace(/\\/g, "/").split("/").pop() || folderTarget.path;
            setWorkspaceRoot(folderTarget.path);
            setWorkspaceName(name);
            saveLastWorkspace(folderTarget.path, name);
          } else if (fileTargets.length > 0 && !workspaceRoot) {
            const firstNorm = fileTargets[0].path.replace(/\\/g, "/");
            const lastSlash = firstNorm.lastIndexOf("/");
            if (lastSlash > 0) {
              const parentDir = fileTargets[0].path.slice(0, lastSlash);
              const parentName = parentDir.replace(/\\/g, "/").split("/").pop() || parentDir;
              setWorkspaceRoot(parentDir);
              setWorkspaceName(parentName);
            }
          }

          for (const ft of fileTargets) {
            const already = restoredTabs.find((t) => t.path === ft.path);
            if (already) {
              restoredActiveId = already.id;
              continue;
            }
            try {
              if (isPdfPath(ft.path)) {
                const bin = await readBinaryFile(ft.path);
                launchTabs.push({
                  id: makeTabId(),
                  title: bin.name,
                  path: bin.path,
                  content: "",
                  savedContent: "",
                  language: "pdf",
                  encoding: "UTF-8",
                  lineEnding: "LF",
                  isDirty: false,
                  isPinned: false,
                  cursorLine: 1,
                  cursorCol: 1,
                  cursorCount: 1,
                  selectionLength: 0,
                  isBinary: true,
                  binaryBase64: bin.base64,
                  sizeBytes: bin.size_bytes,
                });
              } else {
                const payload = await readFileSmart(ft.path);
                launchTabs.push({
                  id: makeTabId(),
                  title: payload.name,
                  path: payload.path,
                  content: payload.content,
                  savedContent: payload.content,
                  language: detectLanguageFromPath(payload.name),
                  encoding: (payload.encoding as EncodingName) || "UTF-8",
                  lineEnding: (payload.line_ending as LineEnding) || "LF",
                  isDirty: false,
                  isPinned: false,
                  cursorLine: 1,
                  cursorCol: 1,
                  cursorCount: 1,
                  selectionLength: 0,
                });
              }
            } catch (err) {
              showToast(
                "Could not open launch file",
                err instanceof Error ? err.message : String(err),
                "error"
              );
            }
          }
        }
      }

      const combined = [...restoredTabs, ...launchTabs];
      if (combined.length > 0) {
        setTabs((prev) => {
          const nonDemo = prev.filter((t) => !t.path?.startsWith("demo://"));
          const existingPaths = new Set(combined.map((t) => t.path).filter(Boolean));
          const extra = nonDemo.filter((t) => !t.path || !existingPaths.has(t.path));
          return [...combined, ...extra];
        });
        const targetActive =
          launchTabs[0]?.id ||
          (combined.some((t) => t.id === restoredActiveId) ? restoredActiveId : combined[0].id);
        setActiveTabId(targetActive);
        if (restoredSecondaryId && combined.some((t) => t.id === restoredSecondaryId)) {
          setSecondaryTabId(restoredSecondaryId);
        }
        if (restoredSplit && restoredSplit !== "none" && launchTabs.length === 0) {
          setSplitMode(restoredSplit);
        }
      }

      sessionHydratedRef.current = true;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-save open session (previous files + unsaved temp buffers + recent list)
  useEffect(() => {
    if (!sessionHydratedRef.current) return;

    const persistNow = () => {
      const realAndTempTabs: PersistedTab[] = tabs
        .filter((t) => !t.path?.startsWith("demo://"))
        .map((t) => ({
          id: t.id,
          title: t.title,
          path: t.path,
          language: t.language,
          encoding: t.encoding,
          lineEnding: t.lineEnding,
          isPinned: t.isPinned,
          isDirty: t.isDirty,
          isBinary: t.isBinary,
          cursorLine: t.cursorLine,
          cursorCol: t.cursorCol,
          // Persist full content for temp/new buffers (path === null) or unsaved edits on disk files
          content:
            !t.isBinary && (t.path === null || t.isDirty)
              ? t.content
              : undefined,
          updatedAt: Date.now(),
        }));

      const payload: PersistedSession = {
        version: 1,
        tabs: realAndTempTabs,
        activeTabId: effectiveActiveTabId,
        secondaryTabId,
        splitMode,
        untitledCounter: untitledCounterRef.current,
        recentFiles: recentFiles.slice(0, 25),
      };
      void savePersistedSession(payload);
    };

    const timer = window.setTimeout(persistNow, 380);
    window.addEventListener("beforeunload", persistNow);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeunload", persistNow);
    };
  }, [tabs, effectiveActiveTabId, secondaryTabId, splitMode, recentFiles]);

  const handleNewTab = useCallback(() => {
    const num = untitledCounterRef.current++;
    const newTab: EditorTab = {
      id: makeTabId(),
      title: `Untitled-${num}.txt`,
      path: null,
      content: "",
      savedContent: "",
      language: "plaintext",
      encoding: "UTF-8",
      lineEnding: "LF",
      isDirty: false,
      isPinned: false,
      cursorLine: 1,
      cursorCol: 1,
      cursorCount: 1,
      selectionLength: 0,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, []);

  const handleNewFileInTree = useCallback(
    async (parentPath?: string) => {
      const name = window.prompt("New file name (e.g. notes.md, script.ts):");
      if (!name || !name.trim()) return;
      const cleanName = name.trim().replace(/^[/\\]+/, "");
      const base = parentPath || workspaceRoot || DEMO_WORKSPACE_ROOT;
      const sep = base.includes("\\") ? "\\" : "/";
      const fullPath = `${base.replace(/[/\\]+$/, "")}${sep}${cleanName}`;

      try {
        await createFsEntry(fullPath, false);
        await refreshTree();
        await handleOpenFileByPath(fullPath);
        showToast("Created file", cleanName, "success");
      } catch (err) {
        showToast(
          "Create file failed",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [workspaceRoot, refreshTree, handleOpenFileByPath, showToast]
  );

  const handleNewFolderInTree = useCallback(
    async (parentPath?: string) => {
      const name = window.prompt("New folder name:");
      if (!name || !name.trim()) return;
      const cleanName = name.trim().replace(/^[/\\]+/, "");
      const base = parentPath || workspaceRoot || DEMO_WORKSPACE_ROOT;
      const sep = base.includes("\\") ? "\\" : "/";
      const fullPath = `${base.replace(/[/\\]+$/, "")}${sep}${cleanName}`;

      try {
        await createFsEntry(fullPath, true);
        await refreshTree();
        showToast("Created folder", cleanName, "success");
      } catch (err) {
        showToast(
          "Create folder failed",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [workspaceRoot, refreshTree, showToast]
  );

  const handleDeleteEntry = useCallback(
    async (path: string) => {
      try {
        await deleteFsEntry(path);
        await refreshTree();
        showToast("Deleted entry", path.split(/[/\\]/).pop(), "info");
      } catch (err) {
        showToast(
          "Delete failed",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [refreshTree, showToast]
  );

  const handleSaveActiveFile = useCallback(async () => {
    if (!activeTab) return;
    try {
      let targetPath = activeTab.path;
      if (!targetPath) {
        if (inTauri) {
          targetPath = await pickSaveAsPath(activeTab.title);
          if (!targetPath) return;
        } else {
          triggerBrowserDownload(activeTab.title, activeTab.content);
          updateTab(activeTab.id, (t) => ({
            ...t,
            savedContent: t.content,
            isDirty: false,
          }));
          showToast("Downloaded file", activeTab.title, "success");
          return;
        }
      }

      const payload = await writeFileSmart(
        targetPath,
        activeTab.content,
        activeTab.encoding,
        activeTab.lineEnding
      );
      updateTab(activeTab.id, (t) => ({
        ...t,
        path: payload.path,
        title: payload.name,
        savedContent: t.content,
        isDirty: false,
      }));
      void refreshTree();
      showToast(
        "Saved",
        `${payload.name} (${activeTab.encoding}, ${activeTab.lineEnding})`,
        "success"
      );
    } catch (err) {
      showToast(
        "Save failed",
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  }, [activeTab, inTauri, updateTab, refreshTree, showToast]);

  const handlePrintActive = useCallback(async () => {
    if (!activeTab) return;
    try {
      if (activeTab.language === "pdf") {
        window.dispatchEvent(new CustomEvent("kunai:print-pdf"));
        return;
      }
      if (activeTab.language === "markdown") {
        await printMarkdownDocument(activeTab.title, activeTab.content);
        return;
      }
      await printTextDocument(activeTab.title, activeTab.content);
    } catch (err) {
      showToast(
        "Print failed",
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  }, [activeTab, showToast]);

  const handleOpenExternalMiniBrowser = useCallback(
    async (url: string) => {
      try {
        await openMiniBrowser(url);
      } catch (err) {
        showToast(
          "Could not open URL",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [showToast]
  );

  const archiveClosedTabs = useCallback(
    (closingTabs: EditorTab[]) => {
      for (const closing of closingTabs) {
        if (!closing || closing.path?.startsWith("demo://")) continue;
        closedTabsRef.current = [closing, ...closedTabsRef.current].slice(0, 25);
        if (closing.path !== null || closing.content.trim().length > 0) {
          const snippet = closing.content.replace(/\s+/g, " ").trim().slice(0, 90);
          recordRecentEntry({
            id: closing.id,
            title: closing.title,
            path: closing.path,
            language: closing.language,
            isTemp: closing.path === null,
            previewText: snippet || undefined,
            content: closing.path === null ? closing.content : undefined,
            openedAt: Date.now(),
          });
        }
      }
    },
    [recordRecentEntry]
  );

  const getVisualTabOrder = (list: EditorTab[]): EditorTab[] => {
    return [...list].sort((a, b) => {
      if (a.isPinned && !b.isPinned) return -1;
      if (!a.isPinned && b.isPinned) return 1;
      return 0;
    });
  };

  const handleCloseTab = useCallback(
    (tabId: string) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx === -1) return prev;
        const closing = prev[idx];
        if (closing) archiveClosedTabs([closing]);
        const next = prev.filter((t) => t.id !== tabId);
        if (tabId === effectiveActiveTabId) {
          const fallback = next[Math.min(idx, next.length - 1)];
          setActiveTabId(fallback?.id ?? "");
        }
        return next;
      });
    },
    [effectiveActiveTabId, archiveClosedTabs]
  );

  const handleCloseOtherTabs = useCallback(
    (keepId: string) => {
      setTabs((prev) => {
        const toClose = prev.filter((t) => t.id !== keepId && !t.isPinned);
        if (toClose.length === 0) return prev;
        archiveClosedTabs(toClose);
        const closeIds = new Set(toClose.map((t) => t.id));
        const next = prev.filter((t) => !closeIds.has(t.id));
        if (closeIds.has(effectiveActiveTabId)) {
          setActiveTabId(keepId);
        }
        return next;
      });
    },
    [effectiveActiveTabId, archiveClosedTabs]
  );

  const handleCloseTabsToRight = useCallback(
    (anchorId: string) => {
      setTabs((prev) => {
        const ordered = getVisualTabOrder(prev);
        const anchorIdx = ordered.findIndex((t) => t.id === anchorId);
        if (anchorIdx === -1) return prev;
        const toClose = ordered.slice(anchorIdx + 1).filter((t) => !t.isPinned);
        if (toClose.length === 0) return prev;
        archiveClosedTabs(toClose);
        const closeIds = new Set(toClose.map((t) => t.id));
        const next = prev.filter((t) => !closeIds.has(t.id));
        if (closeIds.has(effectiveActiveTabId)) {
          setActiveTabId(anchorId);
        }
        return next;
      });
    },
    [effectiveActiveTabId, archiveClosedTabs]
  );

  const handleCloseTabsToLeft = useCallback(
    (anchorId: string) => {
      setTabs((prev) => {
        const ordered = getVisualTabOrder(prev);
        const anchorIdx = ordered.findIndex((t) => t.id === anchorId);
        if (anchorIdx <= 0) return prev;
        const toClose = ordered.slice(0, anchorIdx).filter((t) => !t.isPinned);
        if (toClose.length === 0) return prev;
        archiveClosedTabs(toClose);
        const closeIds = new Set(toClose.map((t) => t.id));
        const next = prev.filter((t) => !closeIds.has(t.id));
        if (closeIds.has(effectiveActiveTabId)) {
          setActiveTabId(anchorId);
        }
        return next;
      });
    },
    [effectiveActiveTabId, archiveClosedTabs]
  );

  const handleCloseAllTabs = useCallback(() => {
    setTabs((prev) => {
      const toClose = prev.filter((t) => !t.isPinned);
      if (toClose.length === 0) return prev;
      archiveClosedTabs(toClose);
      const next = prev.filter((t) => t.isPinned);
      if (!next.some((t) => t.id === effectiveActiveTabId)) {
        setActiveTabId(next[0]?.id ?? "");
      }
      return next;
    });
  }, [effectiveActiveTabId, archiveClosedTabs]);

  const handleOpenRecentFile = useCallback(
    async (entry: RecentFileEntry) => {
      if (entry.path) {
        await handleOpenFileByPath(entry.path);
        return;
      }
      // Reopen saved temp/new buffer!
      const existing = tabs.find((t) => t.id === entry.id);
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      const restored: EditorTab = {
        id: entry.id || makeTabId(),
        title: entry.title,
        path: null,
        content: entry.content ?? "",
        savedContent: "",
        language: entry.language || "plaintext",
        encoding: "UTF-8",
        lineEnding: "LF",
        isDirty: Boolean(entry.content && entry.content.length > 0),
        isPinned: false,
        cursorLine: 1,
        cursorCol: 1,
        cursorCount: 1,
        selectionLength: 0,
      };
      setTabs((prev) => [...prev, restored]);
      setActiveTabId(restored.id);
      showToast("Reopened temp buffer", restored.title, "info");
    },
    [handleOpenFileByPath, tabs, showToast]
  );

  const handleReopenClosedTab = useCallback(async () => {
    const last = closedTabsRef.current.shift();
    if (last) {
      if (last.path) {
        await handleOpenFileByPath(last.path);
      } else {
        setTabs((prev) => [...prev, last]);
        setActiveTabId(last.id);
      }
      showToast("Reopened tab", last.title, "info");
      return;
    }
    if (recentFiles.length > 0) {
      await handleOpenRecentFile(recentFiles[0]);
      return;
    }
    showToast("No recently closed tabs", undefined, "info");
  }, [handleOpenFileByPath, handleOpenRecentFile, recentFiles, showToast]);

  const handlePinTab = useCallback((tabId: string) => {
    setTabs((prev) => {
      const updated = prev.map((t) =>
        t.id === tabId ? { ...t, isPinned: !t.isPinned } : t
      );
      return [
        ...updated.filter((t) => t.isPinned),
        ...updated.filter((t) => !t.isPinned),
      ];
    });
  }, []);

  // Format, Convert & Notepad++ Transforms
  const handleFormatDocument = useCallback(
    async (minify = false) => {
      if (!activeTab) return;
      const fmt = activeTab.language;
      const supported = ["json", "yaml", "toml", "xml", "html", "css", "sql", "csv"];
      if (!supported.includes(fmt)) {
        showToast(
          "Formatter unavailable",
          `No built-in formatter for ${fmt}. Try JSON, YAML, TOML, XML, HTML, CSS, SQL, or CSV.`,
          "warning"
        );
        return;
      }

      const res = await formatDocument(
        activeTab.content,
        fmt,
        settings.tabSize,
        settings.useTabs,
        minify
      );

      if (!res.ok) {
        const loc =
          res.error_line != null
            ? ` (Ln ${res.error_line}${res.error_col != null ? `, Col ${res.error_col}` : ""})`
            : "";
        showToast("Format Error", `${res.error ?? "Parse failed"}${loc}`, "error");
        if (res.error_line) {
          editorRef.current?.jumpToLine(res.error_line, res.error_col ?? 1);
        }
        return;
      }

      handleContentChange(activeTab.id, res.output);
      showToast(
        minify ? "Minified document" : "Formatted document",
        `${activeTab.title} (${fmt.toUpperCase()})`,
        "success"
      );
    },
    [activeTab, settings.tabSize, settings.useTabs, handleContentChange, showToast]
  );

  const handleConvertFormat = useCallback(
    async (toFormat: "json" | "yaml" | "toml" | "csv") => {
      if (!activeTab) return;
      const fromFormat = activeTab.language;
      if (!["json", "yaml", "toml", "csv"].includes(fromFormat)) {
        showToast(
          "Cannot convert format",
          `Source must be JSON, YAML, TOML, or CSV (currently ${fromFormat}).`,
          "warning"
        );
        return;
      }
      if (fromFormat === toFormat) {
        await handleFormatDocument(false);
        return;
      }

      const res = await convertFormat(activeTab.content, fromFormat, toFormat);
      if (!res.ok) {
        showToast("Conversion failed", res.error ?? "Invalid input", "error");
        return;
      }

      const base = activeTab.title.replace(/\.[^.]+$/, "");
      const newTab: EditorTab = {
        id: makeTabId(),
        title: `${base}.${toFormat}`,
        path: null,
        content: res.output,
        savedContent: "",
        language: toFormat as LanguageId,
        encoding: "UTF-8",
        lineEnding: activeTab.lineEnding,
        isDirty: true,
        isPinned: false,
        cursorLine: 1,
        cursorCol: 1,
        cursorCount: 1,
        selectionLength: 0,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      showToast(
        `Converted ${fromFormat.toUpperCase()} → ${toFormat.toUpperCase()}`,
        `Opened ${newTab.title}`,
        "success"
      );
    },
    [activeTab, handleFormatDocument, showToast]
  );

  const handleRunTransform = useCallback(
    async (op: string, arg?: string) => {
      if (!activeTab) return;

      if (op === "gen_uuid") {
        const res = await transformText("", op, arg);
        if (res.ok) {
          if (editorRef.current) {
            editorRef.current.insertText(res.output);
          } else {
            handleContentChange(activeTab.id, activeTab.content + res.output);
          }
          showToast("Inserted UUID v4", res.output, "success");
        } else {
          showToast("Transform error", res.error ?? "Failed", "error");
        }
        return;
      }

      const handle = editorRef.current;
      if (!handle) {
        // In full preview-only mode, apply transform to whole document directly
        const res = await transformText(activeTab.content, op, arg);
        if (!res.ok) {
          showToast("Transform error", res.error ?? "Operation failed", "error");
          return;
        }
        handleContentChange(activeTab.id, res.output);
        showToast(
          `Applied: ${op.replace(/_/g, " ")}`,
          res.stats ?? "Applied to document",
          "success"
        );
        return;
      }

      const res = await handle.applyTransformToSelectionOrDoc((input) =>
        transformText(input, op, arg)
      );
      if (!res) return;

      if (!res.ok) {
        showToast("Transform error", res.error ?? "Operation failed", "error");
        return;
      }

      showToast(
        `Applied: ${op.replace(/_/g, " ")}`,
        res.stats ??
          (cursorInfo.selectionLength > 0
            ? "Applied to selection"
            : "Applied to document"),
        "success"
      );
    },
    [activeTab, cursorInfo.selectionLength, handleContentChange, showToast]
  );

  const handleCancelSearch = useCallback(() => {
    searchReqIdRef.current += 1;
    setIsSearching(false);
    void cancelWorkspaceSearch();
  }, []);

  const handleRunSearch = useCallback(
    async (
      query: string,
      opts: { isRegex: boolean; caseSensitive: boolean; wholeWord: boolean }
    ) => {
      setSearchQuery(query);
      const reqId = ++searchReqIdRef.current;
      if (!query.trim() || !workspaceRoot) {
        setSearchResults([]);
        setSearchDurationMs(null);
        setIsSearching(false);
        return;
      }
      setIsSearching(true);
      const t0 = performance.now();
      try {
        const matches = await searchWorkspace(
          workspaceRoot,
          query,
          opts.isRegex,
          opts.caseSensitive,
          opts.wholeWord,
          300
        );
        if (searchReqIdRef.current !== reqId) return;
        setSearchResults(matches);
        setSearchDurationMs(Math.max(1, Math.round(performance.now() - t0)));
      } catch (err) {
        if (searchReqIdRef.current !== reqId) return;
        showToast(
          "Search error",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      } finally {
        if (searchReqIdRef.current === reqId) {
          setIsSearching(false);
        }
      }
    },
    [workspaceRoot, showToast]
  );

  const handleJumpToMatch = useCallback(
    async (match: SearchMatch) => {
      await handleOpenFileByPath(match.path);
      setSplitMode((prev) => (prev === "preview-only" ? "preview" : prev));
      requestAnimationFrame(() => {
        editorRef.current?.jumpToLine(match.line_number, match.column);
      });
    },
    [handleOpenFileByPath]
  );

  const handleCopyText = useCallback(
    (text: string, label = "Copied to clipboard") => {
      navigator.clipboard?.writeText(text).catch(() => {});
      showToast(label, text.length > 60 ? `${text.slice(0, 60)}…` : text, "success");
    },
    [showToast]
  );

  const handleExtractPdfTextToTab = useCallback(
    (extractedTitle: string, extractedText: string) => {
      const newTab: EditorTab = {
        id: makeTabId(),
        title: extractedTitle,
        path: null,
        content: extractedText,
        savedContent: "",
        language: "plaintext",
        encoding: "UTF-8",
        lineEnding: "LF",
        isDirty: true,
        isPinned: false,
        cursorLine: 1,
        cursorCol: 1,
        cursorCount: 1,
        selectionLength: 0,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      showToast("Extracted PDF text", `Opened ${extractedTitle}`, "success");
    },
    [showToast]
  );

  const handleChangeSplitMode = useCallback(
    (nextMode: SplitMode) => {
      if (nextMode === "preview") {
        handleToggleSideBySidePreview();
        return;
      }
      if (nextMode === "preview-only") {
        handleOpenFullPreviewOnly();
        return;
      }
      setSplitMode((prev) => {
        const resolved = prev === nextMode ? "none" : nextMode;
        if (resolved === "editor" && !secondaryTabId) {
          const other = tabs.find((t) => t.id !== effectiveActiveTabId) ?? tabs[0];
          if (other) setSecondaryTabId(other.id);
        }
        return resolved;
      });
    },
    [
      handleToggleSideBySidePreview,
      handleOpenFullPreviewOnly,
      secondaryTabId,
      tabs,
      effectiveActiveTabId,
    ]
  );

  // Drag resize handlers (sidebar & split pane)
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const mode = draggingResizeRef.current;
      if (!mode) return;
      if (mode === "sidebar") {
        setSidebarWidth(Math.max(200, Math.min(480, e.clientX - 44)));
      } else if (mode === "split" && workspaceSplitRef.current) {
        const rect = workspaceSplitRef.current.getBoundingClientRect();
        const rightWidth = rect.right - e.clientX;
        const ratio = Math.max(0.22, Math.min(0.75, rightWidth / Math.max(1, rect.width)));
        setSplitRatio(ratio);
      }
    };

    const onMouseUp = () => {
      draggingResizeRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;

      if ((mod && e.shiftKey && e.key.toLowerCase() === "p") || e.key === "F1") {
        e.preventDefault();
        setPaletteMode("commands");
        setPaletteOpen(true);
        return;
      }
      if (mod && e.altKey && !e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        handleToggleAlwaysOpenInPreview();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPaletteMode("files");
        setPaletteOpen(true);
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        setPaletteMode("goto");
        setPaletteOpen(true);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarView("search");
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        void handleReopenClosedTab();
        return;
      }
      if (mod && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void handleOpenFileDialog();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveActiveFile();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        handleNewTab();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "w") {
        if (activeTab && !activeTab.isPinned) {
          e.preventDefault();
          handleCloseTab(activeTab.id);
        }
        return;
      }
      if (mod && e.key === "\\") {
        e.preventDefault();
        handleChangeSplitMode("editor");
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        handleToggleSideBySidePreview();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        handleChangeSplitMode("diff");
        return;
      }
      if (e.shiftKey && e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        void handleFormatDocument(false);
        return;
      }
      if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        setSettings((s) => ({ ...s, fontSize: Math.min(24, s.fontSize + 1) }));
        return;
      }
      if (mod && e.key === "-") {
        e.preventDefault();
        setSettings((s) => ({ ...s, fontSize: Math.max(10, s.fontSize - 1) }));
        return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTab,
    handleChangeSplitMode,
    handleCloseTab,
    handleFormatDocument,
    handleNewTab,
    handleOpenFileDialog,
    handleReopenClosedTab,
    handleSaveActiveFile,
    handleToggleAlwaysOpenInPreview,
    handleToggleSideBySidePreview,
  ]);

  const handleDragFileOut = useCallback(
    async (opts: { path?: string | null; tempName?: string; tempContent?: string }) => {
      if (!inTauri || draggingOutRef.current) return;
      draggingOutRef.current = true;
      setIsDraggingFile(false);
      try {
        await startFileDrag(opts);
      } catch (err) {
        showToast(
          "Could not start file drag",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      } finally {
        window.setTimeout(() => {
          draggingOutRef.current = false;
        }, 150);
      }
    },
    [inTauri, showToast]
  );

  const handleRevealInExplorer = useCallback(
    async (path: string) => {
      try {
        await revealInExplorer(path);
      } catch (err) {
        showToast(
          "Reveal in Explorer failed",
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [showToast]
  );

  // Native Tauri v2 drag-in listener (opens real disk paths when dropping files onto Kunai)
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (draggingOutRef.current) {
          setIsDraggingFile(false);
          return;
        }
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDraggingFile(true);
        } else if (payload.type === "leave") {
          setIsDraggingFile(false);
        } else if (payload.type === "drop") {
          setIsDraggingFile(false);
          for (const filePath of payload.paths) {
            void handleOpenFileByPath(filePath);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, [inTauri, handleOpenFileByPath]);

  // Drag & drop local files onto editor window (browser fallback)
  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDraggingFile(false);
      const files = Array.from(e.dataTransfer.files);
      for (const file of files) {
        try {
          if (isPdfPath(file.name)) {
            const buffer = await file.arrayBuffer();
            const base64 = uint8ArrayToBase64(new Uint8Array(buffer));
            const newTab: EditorTab = {
              id: makeTabId(),
              title: file.name,
              path: null,
              content: "",
              savedContent: "",
              language: "pdf",
              encoding: "UTF-8",
              lineEnding: "LF",
              isDirty: false,
              isPinned: false,
              cursorLine: 1,
              cursorCol: 1,
              cursorCount: 1,
              selectionLength: 0,
              isBinary: true,
              binaryBase64: base64,
              sizeBytes: file.size,
            };
            setTabs((prev) => [...prev, newTab]);
            setActiveTabId(newTab.id);
            showToast("Opened PDF", file.name, "success");
            continue;
          }
          const text = await file.text();
          const newTab: EditorTab = {
            id: makeTabId(),
            title: file.name,
            path: null,
            content: text,
            savedContent: text,
            language: detectLanguageFromPath(file.name),
            encoding: "UTF-8",
            lineEnding: text.includes("\r\n") ? "CRLF" : "LF",
            isDirty: false,
            isPinned: false,
            cursorLine: 1,
            cursorCol: 1,
            cursorCount: 1,
            selectionLength: 0,
          };
          setTabs((prev) => [...prev, newTab]);
          setActiveTabId(newTab.id);
          showToast("Opened dropped file", file.name, "success");
        } catch {
          showToast("Could not read dropped file", file.name, "error");
        }
      }
    },
    [showToast]
  );

  const quickOpenFiles = useMemo(() => {
    const openPaths = new Set(
      tabs.map((t) => t.path).filter((p): p is string => Boolean(p))
    );
    if (quickOpenCache) {
      return quickOpenCache.map((item) => ({
        ...item,
        isOpen: openPaths.has(item.path),
      }));
    }
    return flattenTreeFiles(tree, workspaceRoot, openPaths);
  }, [quickOpenCache, tree, workspaceRoot, tabs]);

  // Command Palette registry
  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      // File
      {
        id: "settings.open",
        label: "Settings: Startup Mode & Link Native File Types",
        category: "Settings",
        shortcut: "Ctrl+,",
        keywords: ["demo", "startup", "associate", "link", "extensions", "default", "windows"],
        run: () => setSettingsOpen(true),
      },
      {
        id: "settings.toggleDemoStartup",
        label: settings.openDemoOnStartup
          ? "Disable Demo Workspace on Startup"
          : "Enable Demo Workspace on Startup",
        category: "Settings",
        keywords: ["demo", "startup", "off"],
        run: () => {
          setSettings((s) => {
            const next = !s.openDemoOnStartup;
            showToast(
              next ? "Demo on Startup: ON" : "Demo on Startup: OFF",
              next
                ? "Kunai will open sample demo files on launch."
                : "Kunai will open cleanly or restore your last folder.",
              "info"
            );
            return { ...s, openDemoOnStartup: next };
          });
        },
      },
      {
        id: "workspace.loadDemo",
        label: "Load Demo Workspace Now",
        category: "File",
        keywords: ["demo", "sample", "guide"],
        run: handleLoadDemoWorkspace,
      },
      {
        id: "file.reopenClosed",
        label: "Reopen Last Closed File / Temp Buffer",
        category: "File",
        shortcut: "Ctrl+Shift+T",
        keywords: ["recent", "temp", "restore", "undo", "closed"],
        run: () => void handleReopenClosedTab(),
      },
      {
        id: "tabs.closeOthers",
        label: "Tabs: Close Other Tabs",
        category: "Tabs",
        keywords: ["close", "others", "tabs"],
        run: () => {
          if (effectiveActiveTabId) handleCloseOtherTabs(effectiveActiveTabId);
        },
      },
      {
        id: "tabs.closeRight",
        label: "Tabs: Close Tabs to the Right",
        category: "Tabs",
        keywords: ["close", "right", "tabs"],
        run: () => {
          if (effectiveActiveTabId) handleCloseTabsToRight(effectiveActiveTabId);
        },
      },
      {
        id: "tabs.closeLeft",
        label: "Tabs: Close Tabs to the Left",
        category: "Tabs",
        keywords: ["close", "left", "tabs"],
        run: () => {
          if (effectiveActiveTabId) handleCloseTabsToLeft(effectiveActiveTabId);
        },
      },
      {
        id: "tabs.closeAll",
        label: "Tabs: Close All Unpinned Tabs",
        category: "Tabs",
        keywords: ["close", "all", "tabs"],
        run: handleCloseAllTabs,
      },
      {
        id: "file.print",
        label: "Print Current Document / PDF",
        category: "File",
        keywords: ["print", "pdf", "paper", "export"],
        run: () => void handlePrintActive(),
      },
      {
        id: "view.htmlBrowser",
        label: "Toggle Sandboxed HTML Preview & Mini Browser",
        category: "View",
        keywords: ["html", "browser", "web", "preview", "sandbox", "url"],
        run: () => handleChangeSplitMode("browser"),
      },
      {
        id: "file.new",
        label: "New File",
        category: "File",
        shortcut: "Ctrl+N",
        run: handleNewTab,
      },
      {
        id: "file.open",
        label: "Open File...",
        category: "File",
        run: () => void handleOpenFileDialog(),
      },
      {
        id: "file.openFolder",
        label: "Open Folder...",
        category: "File",
        run: () => void handleOpenFolderDialog(),
      },
      {
        id: "file.save",
        label: "Save File",
        category: "File",
        shortcut: "Ctrl+S",
        run: () => void handleSaveActiveFile(),
      },
      // Preview & View
      {
        id: "view.previewSideBySide",
        label: "Toggle: Preview & Markup Side-by-Side",
        category: "Preview",
        shortcut: "Ctrl+Shift+V",
        keywords: ["split", "preview", "markup", "formatted", "pretty"],
        run: handleToggleSideBySidePreview,
      },
      {
        id: "view.alwaysOpenInPreview",
        label: "Toggle: Always Open in Preview",
        category: "Preview",
        shortcut: "Ctrl+Alt+P",
        description: settings.alwaysOpenInPreview ? "Currently ON" : "Currently OFF",
        keywords: ["auto", "preview", "default"],
        run: handleToggleAlwaysOpenInPreview,
      },
      {
        id: "view.fullPreviewOnly",
        label: "Open Full Preview Only",
        category: "Preview",
        keywords: ["preview", "reader", "formatted"],
        run: handleOpenFullPreviewOnly,
      },
      {
        id: "view.sidebar",
        label: "Toggle Sidebar",
        category: "View",
        shortcut: "Ctrl+B",
        run: () => setSidebarOpen((v) => !v),
      },
      {
        id: "view.diff",
        label: "Toggle Side-by-Side Diff Viewer",
        category: "View",
        shortcut: "Ctrl+Shift+D",
        run: () => handleChangeSplitMode("diff"),
      },
      {
        id: "view.splitEditor",
        label: "Toggle Split Editor",
        category: "View",
        shortcut: "Ctrl+\\",
        run: () => handleChangeSplitMode("editor"),
      },
      {
        id: "view.minimap",
        label: "Toggle Minimap",
        category: "View",
        run: () => setSettings((s) => ({ ...s, showMinimap: !s.showMinimap })),
      },
      {
        id: "view.wordWrap",
        label: "Toggle Word Wrap",
        category: "View",
        run: () => setSettings((s) => ({ ...s, wordWrap: !s.wordWrap })),
      },
      {
        id: "view.find",
        label: "Find in File",
        category: "Search",
        shortcut: "Ctrl+F",
        run: () => editorRef.current?.openFind(false),
      },
      {
        id: "view.replace",
        label: "Find and Replace",
        category: "Search",
        shortcut: "Ctrl+H",
        run: () => editorRef.current?.openFind(true),
      },
      {
        id: "view.searchWorkspace",
        label: "Search Across Workspace",
        category: "Search",
        shortcut: "Ctrl+Shift+F",
        run: () => {
          setSidebarOpen(true);
          setSidebarView("search");
        },
      },
      // Multi-Cursor
      {
        id: "cursor.nextOccurrence",
        label: "Select Next Occurrence",
        category: "Multi-Cursor",
        shortcut: "Ctrl+D",
        run: () => editorRef.current?.selectNextOccurrence(),
      },
      {
        id: "cursor.allOccurrences",
        label: "Select All Occurrences",
        category: "Multi-Cursor",
        run: () => editorRef.current?.selectAllOccurrences(),
      },
      {
        id: "cursor.splitLines",
        label: "Split Selection into Lines",
        category: "Multi-Cursor",
        shortcut: "Ctrl+Shift+L",
        run: () => editorRef.current?.splitSelectionIntoLines(),
      },
      {
        id: "cursor.above",
        label: "Add Cursor Above",
        category: "Multi-Cursor",
        shortcut: "Ctrl+Alt+Up",
        run: () => editorRef.current?.addCursorAbove(),
      },
      {
        id: "cursor.below",
        label: "Add Cursor Below",
        category: "Multi-Cursor",
        shortcut: "Ctrl+Alt+Down",
        run: () => editorRef.current?.addCursorBelow(),
      },
      // Format & Convert
      {
        id: "format.pretty",
        label: "Format / Pretty-Print Document",
        category: "Format",
        shortcut: "Shift+Alt+F",
        run: () => void handleFormatDocument(false),
      },
      {
        id: "format.minify",
        label: "Minify Document",
        category: "Format",
        run: () => void handleFormatDocument(true),
      },
      {
        id: "format.toJson",
        label: "Convert Document to JSON",
        category: "Convert",
        run: () => void handleConvertFormat("json"),
      },
      {
        id: "format.toYaml",
        label: "Convert Document to YAML",
        category: "Convert",
        run: () => void handleConvertFormat("yaml"),
      },
      {
        id: "format.toToml",
        label: "Convert Document to TOML",
        category: "Convert",
        run: () => void handleConvertFormat("toml"),
      },
      {
        id: "format.toCsv",
        label: "Convert Document to CSV",
        category: "Convert",
        run: () => void handleConvertFormat("csv"),
      },
      {
        id: "format.jsonSortKeys",
        label: "JSON: Sort Keys Alphabetically",
        category: "Format",
        run: () => void handleRunTransform("json_sort_keys"),
      },
      // Notepad++ Line Operations
      {
        id: "lines.sortAsc",
        label: "Sort Lines Ascending (A → Z)",
        category: "Lines",
        run: () => void handleRunTransform("sort_asc"),
      },
      {
        id: "lines.sortDesc",
        label: "Sort Lines Descending (Z → A)",
        category: "Lines",
        run: () => void handleRunTransform("sort_desc"),
      },
      {
        id: "lines.sortCi",
        label: "Sort Lines Case-Insensitive",
        category: "Lines",
        run: () => void handleRunTransform("sort_ci_asc"),
      },
      {
        id: "lines.sortNumAsc",
        label: "Sort Lines Numerically (Ascending)",
        category: "Lines",
        run: () => void handleRunTransform("sort_numeric_asc"),
      },
      {
        id: "lines.sortNumDesc",
        label: "Sort Lines Numerically (Descending)",
        category: "Lines",
        run: () => void handleRunTransform("sort_numeric_desc"),
      },
      {
        id: "lines.sortLength",
        label: "Sort Lines by Length",
        category: "Lines",
        run: () => void handleRunTransform("sort_length_asc"),
      },
      {
        id: "lines.dedupe",
        label: "Remove Duplicate Lines (Dedupe)",
        category: "Lines",
        run: () => void handleRunTransform("dedupe_lines"),
      },
      {
        id: "lines.removeEmpty",
        label: "Remove Empty Lines",
        category: "Lines",
        run: () => void handleRunTransform("remove_empty_lines"),
      },
      {
        id: "lines.removeBlank",
        label: "Remove Blank / Whitespace-Only Lines",
        category: "Lines",
        run: () => void handleRunTransform("remove_blank_lines"),
      },
      {
        id: "lines.trimTrailing",
        label: "Trim Trailing Whitespace",
        category: "Lines",
        run: () => void handleRunTransform("trim_trailing"),
      },
      {
        id: "lines.trimLeading",
        label: "Trim Leading Whitespace",
        category: "Lines",
        run: () => void handleRunTransform("trim_leading"),
      },
      {
        id: "lines.trimBoth",
        label: "Trim Leading & Trailing Whitespace",
        category: "Lines",
        run: () => void handleRunTransform("trim_both"),
      },
      {
        id: "lines.reverse",
        label: "Reverse Line Order",
        category: "Lines",
        run: () => void handleRunTransform("reverse_lines"),
      },
      {
        id: "lines.join",
        label: "Join Lines",
        category: "Lines",
        run: () => void handleRunTransform("join_lines"),
      },
      {
        id: "lines.number",
        label: "Number Lines (1. 2. 3.)",
        category: "Lines",
        run: () => void handleRunTransform("number_lines"),
      },
      // Case Transforms
      {
        id: "case.upper",
        label: "Convert to UPPERCASE",
        category: "Case",
        run: () => void handleRunTransform("upper"),
      },
      {
        id: "case.lower",
        label: "Convert to lowercase",
        category: "Case",
        run: () => void handleRunTransform("lower"),
      },
      {
        id: "case.title",
        label: "Convert to Title Case",
        category: "Case",
        run: () => void handleRunTransform("title"),
      },
      {
        id: "case.camel",
        label: "Convert to camelCase",
        category: "Case",
        run: () => void handleRunTransform("camel"),
      },
      {
        id: "case.pascal",
        label: "Convert to PascalCase",
        category: "Case",
        run: () => void handleRunTransform("pascal"),
      },
      {
        id: "case.snake",
        label: "Convert to snake_case",
        category: "Case",
        run: () => void handleRunTransform("snake"),
      },
      {
        id: "case.kebab",
        label: "Convert to kebab-case",
        category: "Case",
        run: () => void handleRunTransform("kebab"),
      },
      {
        id: "case.screaming",
        label: "Convert to SCREAMING_SNAKE_CASE",
        category: "Case",
        run: () => void handleRunTransform("screaming_snake"),
      },
      {
        id: "case.invert",
        label: "Invert Case",
        category: "Case",
        run: () => void handleRunTransform("invert_case"),
      },
      // Encode / Crypto / Dev Utilities
      {
        id: "encode.b64enc",
        label: "Base64 Encode",
        category: "Encode",
        run: () => void handleRunTransform("base64_encode"),
      },
      {
        id: "encode.b64dec",
        label: "Base64 Decode",
        category: "Encode",
        run: () => void handleRunTransform("base64_decode"),
      },
      {
        id: "encode.urlenc",
        label: "URL Percent-Encode",
        category: "Encode",
        run: () => void handleRunTransform("url_encode"),
      },
      {
        id: "encode.urldec",
        label: "URL Percent-Decode",
        category: "Encode",
        run: () => void handleRunTransform("url_decode"),
      },
      {
        id: "encode.htmlenc",
        label: "HTML Entity Encode",
        category: "Encode",
        run: () => void handleRunTransform("html_encode"),
      },
      {
        id: "encode.htmldec",
        label: "HTML Entity Decode",
        category: "Encode",
        run: () => void handleRunTransform("html_decode"),
      },
      {
        id: "encode.hexenc",
        label: "Hex Encode",
        category: "Encode",
        run: () => void handleRunTransform("hex_encode"),
      },
      {
        id: "encode.hexdec",
        label: "Hex Decode",
        category: "Encode",
        run: () => void handleRunTransform("hex_decode"),
      },
      {
        id: "encode.jwt",
        label: "JWT Decode (Header + Payload JSON)",
        category: "Crypto",
        run: () => void handleRunTransform("jwt_decode"),
      },
      {
        id: "hash.md5",
        label: "Hash: MD5",
        category: "Crypto",
        run: () => void handleRunTransform("hash_md5"),
      },
      {
        id: "hash.sha1",
        label: "Hash: SHA-1",
        category: "Crypto",
        run: () => void handleRunTransform("hash_sha1"),
      },
      {
        id: "hash.sha256",
        label: "Hash: SHA-256",
        category: "Crypto",
        run: () => void handleRunTransform("hash_sha256"),
      },
      {
        id: "hash.sha512",
        label: "Hash: SHA-512",
        category: "Crypto",
        run: () => void handleRunTransform("hash_sha512"),
      },
      {
        id: "gen.uuid",
        label: "Insert UUID v4",
        category: "Generate",
        run: () => void handleRunTransform("gen_uuid"),
      },
      {
        id: "time.epochToIso",
        label: "Unix Epoch Timestamp → ISO-8601",
        category: "Generate",
        run: () => void handleRunTransform("timestamp_to_iso"),
      },
      {
        id: "time.isoToEpoch",
        label: "ISO-8601 Date → Unix Epoch Timestamp",
        category: "Generate",
        run: () => void handleRunTransform("iso_to_timestamp"),
      },
    ];

    for (const t of THEME_OPTIONS) {
      list.push({
        id: `theme.${t.id}`,
        label: `Theme: ${t.label}`,
        category: "Theme",
        run: () => {
          setSettings((s) => ({ ...s, theme: t.id }));
          showToast("Theme changed", t.label, "info");
        },
      });
    }

    return list;
  }, [
    effectiveActiveTabId,
    handleChangeSplitMode,
    handleCloseAllTabs,
    handleCloseOtherTabs,
    handleCloseTabsToLeft,
    handleCloseTabsToRight,
    handleConvertFormat,
    handleFormatDocument,
    handleLoadDemoWorkspace,
    handleNewTab,
    handleOpenFileDialog,
    handleOpenFolderDialog,
    handleOpenFullPreviewOnly,
    handlePrintActive,
    handleReopenClosedTab,
    handleRunTransform,
    handleSaveActiveFile,
    handleToggleAlwaysOpenInPreview,
    handleToggleSideBySidePreview,
    settings.alwaysOpenInPreview,
    settings.openDemoOnStartup,
    showToast,
  ]);

  const secondaryTab = useMemo(() => {
    const found = tabs.find((t) => t.id === secondaryTabId);
    if (found) return found;
    return tabs.find((t) => t.id !== effectiveActiveTabId) ?? activeTab;
  }, [tabs, secondaryTabId, effectiveActiveTabId, activeTab]);

  const totalLines = useMemo(
    () => (activeTab ? activeTab.content.split("\n").length : 1),
    [activeTab]
  );

  return (
    <div
      className="kunai-app"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDraggingFile) setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={handleDrop}
    >
      <TitleBar
        workspaceName={workspaceName}
        activeTab={activeTab}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        splitMode={splitMode}
        onChangeSplitMode={handleChangeSplitMode}
        alwaysOpenInPreview={settings.alwaysOpenInPreview}
        onToggleAlwaysOpenInPreview={handleToggleAlwaysOpenInPreview}
        canPreviewActive={activePreviewSecurity.allowed}
        previewBlockedReason={activePreviewSecurity.reason}
        theme={settings.theme}
        onChangeTheme={(theme: ThemeId) => setSettings((s) => ({ ...s, theme }))}
        onOpenCommandPalette={() => {
          setPaletteMode("commands");
          setPaletteOpen(true);
        }}
        onOpenQuickOpen={() => {
          setPaletteMode("files");
          setPaletteOpen(true);
        }}
        onNewFile={handleNewTab}
        onOpenFile={() => void handleOpenFileDialog()}
        onOpenFolder={() => void handleOpenFolderDialog()}
        onSaveFile={() => void handleSaveActiveFile()}
        onPrintFile={() => void handlePrintActive()}
        onOpenSettings={() => setSettingsOpen(true)}
        isTauri={inTauri}
      />

      <div className="kunai-main">
        <Sidebar
          isOpen={sidebarOpen}
          activeView={sidebarView}
          onSelectView={(v) => {
            if (sidebarOpen && v === sidebarView) {
              setSidebarOpen(false);
            } else {
              setSidebarOpen(true);
              setSidebarView(v);
            }
          }}
          width={sidebarWidth}
          workspaceName={workspaceName}
          workspaceRoot={workspaceRoot}
          tree={tree}
          activeFilePath={activeTab?.path ?? null}
          onOpenFile={(p) => void handleOpenFileByPath(p)}
          onExpandDirectory={handleExpandDirectory}
          loadingDirs={loadingDirs}
          onOpenFolder={() => void handleOpenFolderDialog()}
          onRefreshTree={() => void refreshTree()}
          onNewFile={(p) => void handleNewFileInTree(p)}
          onNewTempFile={handleNewTab}
          onNewFolder={(p) => void handleNewFolderInTree(p)}
          onDeleteEntry={(p) => void handleDeleteEntry(p)}
          onDragFileOut={(opts) => void handleDragFileOut(opts)}
          onRevealInExplorer={(p) => void handleRevealInExplorer(p)}
          recentFiles={recentFiles}
          onOpenRecentFile={(entry) => void handleOpenRecentFile(entry)}
          onClearRecentFiles={() => setRecentFiles([])}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          searchResults={searchResults}
          isSearching={isSearching}
          searchDurationMs={searchDurationMs}
          onCancelSearch={handleCancelSearch}
          onRunSearch={(q, opts) => void handleRunSearch(q, opts)}
          onJumpToMatch={(m) => void handleJumpToMatch(m)}
          activeTab={activeTab}
          onJumpToLine={(ln) => {
            if (splitMode === "preview-only") {
              setSplitMode("preview");
              requestAnimationFrame(() => editorRef.current?.jumpToLine(ln, 1));
            } else {
              editorRef.current?.jumpToLine(ln, 1);
            }
          }}
          onRunTransform={(op, arg) => void handleRunTransform(op, arg)}
          onFormatDocument={(minify) => void handleFormatDocument(minify)}
          onConvertFormat={(fmt) => void handleConvertFormat(fmt)}
          selectionInfo={cursorInfo}
          docStats={docStats}
        />

        {sidebarOpen && (
          <div
            className="kunai-resize-handle"
            onMouseDown={() => {
              draggingResizeRef.current = "sidebar";
              document.body.style.cursor = "col-resize";
              document.body.style.userSelect = "none";
            }}
          />
        )}

        <div className="kunai-workbench">
          <TabBar
            tabs={tabs}
            activeTabId={effectiveActiveTabId}
            onSelectTab={setActiveTabId}
            onCloseTab={handleCloseTab}
            onCloseOtherTabs={handleCloseOtherTabs}
            onCloseTabsToRight={handleCloseTabsToRight}
            onCloseTabsToLeft={handleCloseTabsToLeft}
            onCloseAllTabs={handleCloseAllTabs}
            onCopyTabPath={(p) => handleCopyText(p, "Copied file path")}
            onDragFileOut={(opts) => void handleDragFileOut(opts)}
            onRevealInExplorer={(p) => void handleRevealInExplorer(p)}
            onPinTab={handlePinTab}
            onNewTab={handleNewTab}
            onFormatActive={() => void handleFormatDocument(false)}
            onTogglePreview={handleToggleSideBySidePreview}
            splitMode={splitMode}
            alwaysOpenInPreview={settings.alwaysOpenInPreview}
            onToggleAlwaysOpenInPreview={handleToggleAlwaysOpenInPreview}
            canPreviewActive={activePreviewSecurity.allowed}
            previewBlockedReason={activePreviewSecurity.reason}
          />

          <div ref={workspaceSplitRef} className="kunai-workspace-split">
            {splitMode === "preview-only" && activeTab && activePreviewSecurity.allowed ? (
              <div className="kunai-full-preview-pane">
                <FormatPreview
                  mode="preview"
                  isFullPreview
                  tab={activeTab}
                  allTabs={tabs}
                  onToggleSideBySide={handlePreviewHeaderToggleSideBySide}
                  onFormatDocument={formatDocument}
                  tabSize={settings.tabSize}
                  useTabs={settings.useTabs}
                  onConvertFormat={(fmt) => void handleConvertFormat(fmt)}
                  onQueryJson={queryJson}
                  onComputeDiff={computeDiff}
                  onClose={() => setSplitMode("none")}
                  onCopyText={handleCopyText}
                  onJumpToLine={(ln) => {
                    setSplitMode("preview");
                    requestAnimationFrame(() =>
                      editorRef.current?.jumpToLine(ln, 1)
                    );
                  }}
                />
              </div>
            ) : (
              <>
                <div className="kunai-primary-pane">
                  {activeTab ? (
                    activeTab.language === "pdf" && activeTab.binaryBase64 ? (
                      <PdfViewer
                        title={activeTab.title}
                        filePath={activeTab.path}
                        base64Data={activeTab.binaryBase64}
                        sizeBytes={activeTab.sizeBytes}
                        onExtractTextToTab={handleExtractPdfTextToTab}
                        onCopyText={handleCopyText}
                      />
                    ) : (
                      <EditorPane
                        ref={editorRef}
                        tabId={activeTab.id}
                        content={activeTab.content}
                        language={activeTab.language}
                        settings={settings}
                        onChange={(val) => handleContentChange(activeTab.id, val)}
                        onCursorChange={handleCursorChange}
                        onValidate={validateDocument}
                        onRequestFormat={() => void handleFormatDocument(false)}
                      />
                    )
                  ) : (
                    <div className="kunai-empty-state">
                      <div className="kunai-empty-title">Kunai</div>
                      <div>Open a folder, file, or PDF to start editing at native speed.</div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 6 }}>
                        <button
                          type="button"
                          className="kunai-btn primary"
                          onClick={() => void handleOpenFolderDialog()}
                        >
                          Open Folder
                        </button>
                        <button
                          type="button"
                          className="kunai-btn"
                          onClick={() => void handleOpenFileDialog()}
                        >
                          Open File (Ctrl+O)
                        </button>
                        <button
                          type="button"
                          className="kunai-btn"
                          onClick={handleNewTab}
                        >
                          New File (Ctrl+N)
                        </button>
                        <button
                          type="button"
                          className="kunai-btn"
                          onClick={() => setSettingsOpen(true)}
                        >
                          Link File Types &amp; Settings
                        </button>
                        <button
                          type="button"
                          className="kunai-btn"
                          onClick={handleLoadDemoWorkspace}
                        >
                          Load Demo
                        </button>
                      </div>
                      <div className="kunai-empty-shortcuts">
                        <span>Command Palette</span>
                        <kbd className="kunai-kbd">Ctrl+Shift+P</kbd>
                        <span>Quick Open File</span>
                        <kbd className="kunai-kbd">Ctrl+P</kbd>
                        <span>Reopen Closed / Temp Tab</span>
                        <kbd className="kunai-kbd">Ctrl+Shift+T</kbd>
                        <span>Settings &amp; File Associations</span>
                        <kbd className="kunai-kbd">Ctrl+,</kbd>
                        <span>Always Open in Preview</span>
                        <kbd className="kunai-kbd">Ctrl+Alt+P</kbd>
                        <span>Preview &amp; Markup Side-by-Side</span>
                        <kbd className="kunai-kbd">Ctrl+Shift+V</kbd>
                      </div>
                      {recentFiles.length > 0 && (
                        <div style={{ marginTop: 12, width: "100%", maxWidth: 440 }}>
                          <div
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              textTransform: "uppercase",
                              letterSpacing: "0.06em",
                              color: "var(--text-muted)",
                              marginBottom: 6,
                              textAlign: "left",
                            }}
                          >
                            Recent Files &amp; Temp Buffers
                          </div>
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            {recentFiles.slice(0, 6).map((entry) => (
                              <button
                                key={entry.id}
                                type="button"
                                className="kunai-btn"
                                onClick={() => void handleOpenRecentFile(entry)}
                                style={{
                                  justifyContent: "space-between",
                                  width: "100%",
                                  padding: "6px 10px",
                                }}
                              >
                                <span
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {entry.title}
                                </span>
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    color: entry.isTemp ? "var(--warning)" : "var(--text-muted)",
                                    fontFamily: "var(--font-mono)",
                                    marginLeft: 10,
                                    flexShrink: 0,
                                  }}
                                >
                                  {entry.isTemp ? "TEMP" : entry.path?.split(/[/\\]/).slice(-2, -1)[0] ?? ""}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {splitMode !== "none" &&
                  splitMode !== "preview-only" &&
                  activeTab && (
                    <>
                      <div
                        className="kunai-resize-handle"
                        onMouseDown={() => {
                          draggingResizeRef.current = "split";
                          document.body.style.cursor = "col-resize";
                          document.body.style.userSelect = "none";
                        }}
                      />
                      <div
                        className="kunai-secondary-pane"
                        style={{ width: `${Math.round(splitRatio * 100)}%` }}
                      >
                        {splitMode === "editor" && secondaryTab ? (
                          <>
                            <div className="kunai-secondary-header">
                              <select
                                className="kunai-secondary-select"
                                value={secondaryTab.id}
                                onChange={(e) => setSecondaryTabId(e.target.value)}
                                aria-label="Secondary editor file"
                              >
                                {tabs.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.title}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="kunai-icon-btn sm"
                                onClick={() => setSplitMode("none")}
                                title="Close Split Editor"
                              >
                                <X size={14} />
                              </button>
                            </div>
                            {secondaryTab.language === "pdf" && secondaryTab.binaryBase64 ? (
                              <PdfViewer
                                title={secondaryTab.title}
                                filePath={secondaryTab.path}
                                base64Data={secondaryTab.binaryBase64}
                                sizeBytes={secondaryTab.sizeBytes}
                                onExtractTextToTab={handleExtractPdfTextToTab}
                                onCopyText={handleCopyText}
                              />
                            ) : (
                              <EditorPane
                                tabId={`split-${secondaryTab.id}`}
                                content={secondaryTab.content}
                                language={secondaryTab.language}
                                settings={settings}
                                onChange={(val) =>
                                  handleContentChange(secondaryTab.id, val)
                                }
                                onCursorChange={() => {}}
                                onValidate={validateDocument}
                                onRequestFormat={() => void handleFormatDocument(false)}
                              />
                            )}
                          </>
                        ) : splitMode === "browser" ? (
                          <HtmlBrowserPane
                            title={activeTab.title}
                            htmlContent={activeTab.content}
                            isHtmlFile={
                              activeTab.language === "html" ||
                              /\.html?$/i.test(activeTab.title)
                            }
                            isTauri={inTauri}
                            onOpenExternalMiniBrowser={(u) => void handleOpenExternalMiniBrowser(u)}
                            onPrintHtml={() => void handlePrintActive()}
                            onClose={() => setSplitMode("none")}
                          />
                        ) : (
                          <FormatPreview
                            mode={splitMode === "diff" ? "diff" : "preview"}
                            isFullPreview={false}
                            tab={activeTab}
                            allTabs={tabs}
                            onToggleSideBySide={handlePreviewHeaderToggleSideBySide}
                            onFormatDocument={formatDocument}
                            tabSize={settings.tabSize}
                            useTabs={settings.useTabs}
                            onConvertFormat={(fmt) => void handleConvertFormat(fmt)}
                            onQueryJson={queryJson}
                            onComputeDiff={computeDiff}
                            onClose={() => setSplitMode("none")}
                            onCopyText={handleCopyText}
                            onJumpToLine={(ln) => editorRef.current?.jumpToLine(ln, 1)}
                          />
                        )}
                      </div>
                    </>
                  )}
              </>
            )}
          </div>
        </div>
      </div>

      <StatusBar
        tab={activeTab}
        cursor={cursorInfo}
        docStats={docStats}
        settings={settings}
        alwaysOpenInPreview={settings.alwaysOpenInPreview}
        onToggleAlwaysOpenInPreview={handleToggleAlwaysOpenInPreview}
        canPreviewActive={activePreviewSecurity.allowed}
        previewBlockedReason={activePreviewSecurity.reason}
        onOpenGotoLine={() => {
          setPaletteMode("goto");
          setPaletteOpen(true);
        }}
        onChangeLanguage={(lang) => {
          if (activeTab) {
            updateTab(activeTab.id, (t) => ({ ...t, language: lang }));
          }
        }}
        onChangeEncoding={(encoding) => {
          if (activeTab) {
            updateTab(activeTab.id, (t) => ({ ...t, encoding, isDirty: true }));
          }
        }}
        onChangeLineEnding={(lineEnding) => {
          if (activeTab) {
            updateTab(activeTab.id, (t) => ({ ...t, lineEnding, isDirty: true }));
          }
        }}
        onToggleIndentMode={() =>
          setSettings((s) => ({ ...s, useTabs: !s.useTabs }))
        }
        onChangeTabSize={(tabSize) =>
          setSettings((s) => ({ ...s, tabSize }))
        }
        onToggleWordWrap={() =>
          setSettings((s) => ({ ...s, wordWrap: !s.wordWrap }))
        }
        onToggleMinimap={() =>
          setSettings((s) => ({ ...s, showMinimap: !s.showMinimap }))
        }
        onChangeTheme={(theme) => setSettings((s) => ({ ...s, theme }))}
        onValidateClick={() => {
          if (
            activeTab?.validation &&
            !activeTab.validation.valid &&
            activeTab.validation.line
          ) {
            if (splitMode === "preview-only") setSplitMode("preview");
            const ln = activeTab.validation.line;
            const col = activeTab.validation.column ?? 1;
            requestAnimationFrame(() => editorRef.current?.jumpToLine(ln, col));
          }
        }}
      />

      <CommandPalette
        isOpen={paletteOpen}
        mode={paletteMode}
        onClose={() => {
          setPaletteOpen(false);
          editorRef.current?.focus();
        }}
        onSwitchMode={setPaletteMode}
        commands={commands}
        files={quickOpenFiles}
        onOpenFile={(path) => {
          setPaletteOpen(false);
          void handleOpenFileByPath(path);
        }}
        onJumpToLine={(line, col) => {
          setPaletteOpen(false);
          if (splitMode === "preview-only") {
            setSplitMode("preview");
            requestAnimationFrame(() =>
              editorRef.current?.jumpToLine(line, col ?? 1)
            );
          } else {
            editorRef.current?.jumpToLine(line, col ?? 1);
          }
        }}
        totalLines={totalLines}
        currentLine={cursorInfo.line}
      />

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
        onLoadDemoWorkspace={handleLoadDemoWorkspace}
        isTauri={inTauri}
        onToast={showToast}
      />

      {isDraggingFile && (
        <div className="kunai-drop-overlay">
          <div className="kunai-drop-card">Drop files to open in Kunai</div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="kunai-toast-stack" role="status" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className={`kunai-toast ${toast.kind}`}>
              <div className="kunai-toast-title">{toast.title}</div>
              {toast.detail && (
                <div className="kunai-toast-detail">{toast.detail}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
