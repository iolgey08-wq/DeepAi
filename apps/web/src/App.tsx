import { Fragment, useEffect, useRef, useState } from "react";
import type { DragEvent, FormEvent } from "react";
import { Bot, BrainCircuit, Check, Code2, Copy, Download, FileText, Folder, FolderPlus, GitBranch, Globe, Menu, Paperclip, Pencil, Plus, RefreshCw, Search, Send, Sparkles, Square, Star, Trash2, User, Wifi, WifiOff, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Message = { role: "user" | "assistant"; content: string; thinkingMode?: boolean; reasoningSummary?: string; files?: Array<{ filename: string; data: string }>; images?: string[] };
type PendingAttachment = { name: string; data: string; kind: "file" | "image" };
type Conversation = { id: string; title: string; updatedAt: number; messages: Message[]; projectId?: string };
type Project = { id: string; name: string; createdAt: number };
type UsageStats = { dateUtc: string; requests: number; inputTokens: number; outputTokens: number; providerUsage?: { reportedRequests: number; unavailableRequests: number; complete: boolean }; activeGenerations: number; limits: { perDay: number; inputTokens: number; outputTokens: number } };
type AdminOverview = { model: string; reasoningEffort: string; service: { apiConfigured: boolean; databaseConfigured: boolean; telegramConfigured: boolean }; limits: Record<string, number>; adminSessionSeconds: number };
type ToolCapabilities = { webSearch: boolean; codeInterpreter: boolean };

function splitThinkingSummary(value: string, final = false): { content: string; summary: string; pending: boolean } {
  const opening = "<deepai_summary>";
  const closing = "</deepai_summary>";
  const start = value.indexOf(opening);
  if (start < 0) return { content: value, summary: "", pending: false };
  const end = value.indexOf(closing, start + opening.length);
  if (end < 0) return final
    ? { content: value.replace(opening, "").trim(), summary: "", pending: false }
    : { content: "", summary: "", pending: true };
  const summary = value.slice(start + opening.length, end).trim();
  const content = (value.slice(0, start) + value.slice(end + closing.length)).trim();
  return { content, summary, pending: false };
}

function isMessage(value: unknown): value is Message {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (candidate.role === "user" || candidate.role === "assistant") && typeof candidate.content === "string";
}

function normalizeImportMessage(value: unknown): { message: Message; removedAttachments: number } | null {
  if (!isMessage(value)) return null;
  const candidate = value as unknown as Record<string, unknown>;
  if (value.content.length > 20000) return null;
  let removedAttachments = 0;
  const files: NonNullable<Message["files"]> = [];
  if (candidate.files !== undefined) {
    if (Array.isArray(candidate.files)) {
      for (const item of candidate.files) {
        if (files.length >= 4 || !item || typeof item !== "object") { removedAttachments++; continue; }
        const file = item as Record<string, unknown>;
        if (typeof file.filename !== "string" || file.filename.length > 120 ||
            !/^[\p{L}\p{N} _().-]+\.[a-z0-9]+$/iu.test(file.filename) ||
            typeof file.data !== "string" || file.data.length > 140_000_000) {
          removedAttachments++;
          continue;
        }
        const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(file.data);
        if (!match || match[2].length % 4 !== 0 || !isSupportedFile(file.filename, match[1].toLowerCase())) { removedAttachments++; continue; }
        const padding = match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0;
        if (Math.floor(match[2].length * 3 / 4) - padding > (["apk", "exe"].includes(file.filename.split(".").pop()?.toLowerCase() ?? "") ? 100 : 4) * 1024 * 1024) { removedAttachments++; continue; }
        files.push({ filename: file.filename, data: file.data });
      }
    } else {
      removedAttachments++;
    }
  }
  if (candidate.images !== undefined) removedAttachments += Array.isArray(candidate.images) ? candidate.images.length : 1;
  if (candidate.audio !== undefined) removedAttachments++;
  if (candidate.video !== undefined) removedAttachments++;
  if (candidate.role === "assistant" && files.length) {
    removedAttachments += files.length;
    files.length = 0;
  }
  if (!value.content.trim() && files.length === 0) return null;
  return {
    message: { role: value.role, content: value.content, ...(files.length ? { files } : {}) },
    removedAttachments
  };
}

function readStoredValue(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function loadConversations(): Conversation[] {
  try {
    const raw = readStoredValue("deepai-conversations");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is Conversation => item !== null && typeof item === "object" && typeof item.id === "string" && typeof item.title === "string" && typeof item.updatedAt === "number" && Array.isArray(item.messages) && item.messages.every(isMessage)).slice(0, 30);
  } catch { return []; }
}

function loadLegacyMessages(): Message[] {
  try {
    const raw = readStoredValue("deepai-chat-history");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isMessage).slice(-100);
  } catch { return []; }
}

const SUPPORTED_FILE_EXTENSIONS = ["pdf", "txt", "rtf", "doc", "xls", "ppt", "docx", "xlsx", "pptx", "odt", "ods", "odp", "png", "jpg", "jpeg", "webp", "csv", "tsv", "md", "json", "xml", "html", "htm", "yaml", "yml", "zip", "py", "js", "jsx", "ts", "tsx", "css", "sql", "java", "c", "h", "cpp", "hpp", "go", "rs", "sh", "toml", "ini", "log", "env", "properties", "bat", "ps1", "php", "rb", "swift", "kt", "cs", "r", "tex", "vue", "svelte", "ipynb", "apk", "exe"];
const OFFICE_FILE_MIMES: Record<string, string> = {
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation"
};
function isSupportedFile(filename: string, mime: string) {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  if (!SUPPORTED_FILE_EXTENSIONS.includes(extension)) return false;
  if (!mime) return true;
  if (["png", "jpg", "jpeg", "webp"].includes(extension)) return extension === "png" ? mime === "image/png" : extension === "webp" ? mime === "image/webp" : mime === "image/jpeg";
  if (extension === "pdf") return mime === "application/pdf";
  if (extension === "apk") return ["application/vnd.android.package-archive", "application/zip", "application/octet-stream"].includes(mime);
  if (extension === "exe") return ["application/vnd.microsoft.portable-executable", "application/x-msdownload", "application/octet-stream"].includes(mime);
  if (extension === "zip") return ["application/zip", "application/x-zip-compressed"].includes(mime);
  if (OFFICE_FILE_MIMES[extension]) return mime === OFFICE_FILE_MIMES[extension];
  if (extension === "json" || extension === "ipynb") return ["application/json", "text/json", "text/plain"].includes(mime);
  if (extension === "csv") return ["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"].includes(mime);
  if (extension === "tsv") return ["text/tab-separated-values", "text/plain"].includes(mime);
  if (extension === "xml") return ["application/xml", "text/xml", "text/plain"].includes(mime);
  if (extension === "html" || extension === "htm") return ["text/html", "application/xhtml+xml", "text/plain"].includes(mime);
  if (extension === "yaml" || extension === "yml") return ["application/yaml", "text/yaml", "application/x-yaml", "text/plain"].includes(mime);
  if (extension === "rtf") return ["application/rtf", "text/rtf", "text/plain"].includes(mime);
  return mime.startsWith("text/") || ["application/javascript", "application/x-javascript", "application/sql", "application/toml"].includes(mime);
}

type ServiceStatus = "checking" | "ready" | "needs-key" | "offline";
function conversationDateGroup(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const difference = Math.round((today - day) / 86_400_000);
  if (difference === 0) return "Сегодня";
  if (difference === 1) return "Вчера";
  if (difference < 7) return "На этой неделе";
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const suggestions = ["Объясни сложную тему простыми словами", "Помоги написать и проверить код", "Составь план обучения на неделю"];

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>(loadConversations);
  const [historyQuery, setHistoryQuery] = useState("");
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [conversationSearchQuery, setConversationSearchQuery] = useState("");
  const [conversationSearchIndex, setConversationSearchIndex] = useState(-1);
  const [projects, setProjects] = useState<Project[]>(() => { try { const raw = localStorage.getItem("deepai-projects"); const parsed: unknown = raw ? JSON.parse(raw) : []; return Array.isArray(parsed) ? parsed.filter((item): item is Project => item && typeof item.id === "string" && typeof item.name === "string" && typeof item.createdAt === "number") : []; } catch { return []; } });
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [temporaryChat, setTemporaryChat] = useState(false);
  const [pinnedConversationIds, setPinnedConversationIds] = useState<string[]>(() => { try { const raw = localStorage.getItem("deepai-pinned-conversations"); const parsed: unknown = raw ? JSON.parse(raw) : []; return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []; } catch { return []; } });
  const [activeConversationId, setActiveConversationId] = useState(() => readStoredValue("deepai-active-conversation") || crypto.randomUUID());
  const [messages, setMessages] = useState<Message[]>(() => {
    const activeId = readStoredValue("deepai-active-conversation");
    const savedConversation = loadConversations().find((item) => item.id === activeId);
    return savedConversation?.messages ?? loadLegacyMessages();
  });
  const [draft, setDraft] = useState("");
  const [copiedMessage, setCopiedMessage] = useState("");
  const [showLatestButton, setShowLatestButton] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ServiceStatus>("checking");
  const [toolCapabilities, setToolCapabilities] = useState<ToolCapabilities>({ webSearch: false, codeInterpreter: false });
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [thinkingModeEnabled, setThinkingModeEnabled] = useState(false);
  const [codeInterpreterEnabled, setCodeInterpreterEnabled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [accountMode, setAccountMode] = useState(false);
  const [authError, setAuthError] = useState("");
  const [usage, setUsage] = useState<UsageStats | null>(null);
  const [syncWarning, setSyncWarning] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountEmail, setAccountEmail] = useState("");
  const [currentAccountPassword, setCurrentAccountPassword] = useState("");
  const [newAccountPassword, setNewAccountPassword] = useState("");
  const [confirmNewAccountPassword, setConfirmNewAccountPassword] = useState("");
  const [deleteAccountPassword, setDeleteAccountPassword] = useState("");
  const [accountMessage, setAccountMessage] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => readStoredValue("deepai-theme") === "light" ? "light" : "dark");
  const [adminDialogOpen, setAdminDialogOpen] = useState(false);
  const [adminCode, setAdminCode] = useState("");
  const [adminError, setAdminError] = useState("");
  const [adminOverview, setAdminOverview] = useState<AdminOverview | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [imagePrompt, setImagePrompt] = useState("");
  const [generatedImage, setGeneratedImage] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState("");
  const [imageRetryAfter, setImageRetryAfter] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const imageDialogRef = useRef<HTMLElement>(null);
  const settingsDialogRef = useRef<HTMLElement>(null);
  const adminDialogRef = useRef<HTMLElement>(null);
  const shouldAutoScroll = useRef(true);
  const historySearchRef = useRef<HTMLInputElement>(null);
  const conversationSearchRef = useRef<HTMLInputElement>(null);
  const messageRefs = useRef<Map<number, HTMLElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const historyLoaded = useRef(false);
  const projectsLoaded = useRef(false);
  const projectsPersistent = useRef(false);
  const preferencesLoaded = useRef(false);
  const preferencesPersistent = useRef(false);
  const historySaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyWriteQueue = useRef<Promise<void>>(Promise.resolve());
  const historyWriteGeneration = useRef(0);
  const accountSyncGeneration = useRef(0);
  const adminRequestGeneration = useRef(0);

  useEffect(() => {
    if (imageRetryAfter <= 0) return;
    const timer = window.setInterval(() => setImageRetryAfter((remaining) => Math.max(0, remaining - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [imageRetryAfter]);

  useEffect(() => {
    // A delayed mount-time status response must not overwrite a newer login,
    // logout, or account-deletion transition. Never leave the app on its
    // connection screen indefinitely if the server or database stalls.
    let generation = accountSyncGeneration.current;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      // Release the startup UI even if a stale browser bundle or fetch implementation
      // does not deliver the abort rejection promptly.
      if (generation === accountSyncGeneration.current) {
        setAuthRequired(false);
        setStatus("offline");
        setAuthChecking(false);
      }
    }, 8_000);
    fetch("/api/auth/status", { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Authentication status unavailable");
        return response.json();
      })
      .then((data: { required: boolean; authenticated: boolean; mode?: string }) => {
        if (generation !== accountSyncGeneration.current) return;
        const isAccountSession = data.mode === "accounts" && data.authenticated;
        if (isAccountSession) {
          // A persisted account cookie can restore a session without running
          // the login handler. Never hydrate account data from shared browser
          // storage before loading this account's server-side records.
          historyWriteGeneration.current += 1;
          accountSyncGeneration.current += 1;
          // This mount-time request now owns the new generation as well.
          // Otherwise its finally handler would skip releasing the startup screen.
          generation = accountSyncGeneration.current;
          if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
          historyLoaded.current = false;
          projectsLoaded.current = false;
          projectsPersistent.current = false;
          preferencesLoaded.current = false;
          preferencesPersistent.current = false;
          setConversations([]);
          setProjects([]);
          setSelectedProjectId(null);
          setPinnedConversationIds([]);
          setMessages([]);
          setHistoryQuery("");
          setConversationSearchQuery("");
          setConversationSearchOpen(false);
          setPendingFiles([]);
          setDraft("");
          setTemporaryChat(false);
          setActiveConversationId(crypto.randomUUID());
          setTheme("dark");
          setSyncWarning("");
          setAccountEmail("");
          try {
            localStorage.removeItem("deepai-conversations");
            localStorage.removeItem("deepai-chat-history");
            localStorage.removeItem("deepai-projects");
            localStorage.removeItem("deepai-pinned-conversations");
            localStorage.removeItem("deepai-active-conversation");
            localStorage.removeItem("deepai-theme");
          } catch { /* Local cache may be unavailable */ }
        }
        setAuthRequired(data.required);
        setAuthenticated(data.authenticated);
        setAccountMode(data.mode === "accounts");
      })
      .catch(() => {
        if (generation === accountSyncGeneration.current) {
          setAuthRequired(false);
          setStatus("offline");
        }
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (generation === accountSyncGeneration.current) setAuthChecking(false);
      });
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  useEffect(() => {
    if (!accountMode || !authenticated) return;
    let cancelled = false;
    const generation = accountSyncGeneration.current;
    fetch("/api/auth/me").then(async (response) => {
      if (!response.ok) throw new Error("Не удалось загрузить аккаунт");
      return response.json() as Promise<{ email?: string }>;
    }).then((data) => {
      if (!cancelled && generation === accountSyncGeneration.current) setAccountEmail(data.email ?? "");
    }).catch(() => {
      if (!cancelled && generation === accountSyncGeneration.current) setAccountEmail("");
    });
    return () => { cancelled = true; };
  }, [accountMode, authenticated]);

  useEffect(() => {
    fetch("/api/health").then(async (r) => {
      if (!r.ok) return setStatus("offline");
      const health = await r.json() as { qwenConfigured?: boolean };
      setStatus(health.qwenConfigured ? "ready" : "needs-key");
    }).catch(() => setStatus("offline"));
  }, []);

  useEffect(() => {
    if (authChecking || (authRequired && !authenticated)) return;
    let cancelled = false;
    fetch("/api/capabilities").then(async (response) => {
      if (!response.ok) throw new Error("Capabilities unavailable");
      return response.json() as Promise<{ tools?: Partial<ToolCapabilities> }>;
    }).then((data) => {
      if (cancelled) return;
      const capabilities = {
        webSearch: data.tools?.webSearch === true,
        codeInterpreter: data.tools?.codeInterpreter === true
      };
      setToolCapabilities(capabilities);
      if (!capabilities.webSearch) setWebSearchEnabled(false);
      if (!capabilities.codeInterpreter) setCodeInterpreterEnabled(false);
    }).catch(() => {
      if (!cancelled) setToolCapabilities({ webSearch: false, codeInterpreter: false });
    });
    return () => { cancelled = true; };
  }, [authChecking, authRequired, authenticated]);
  async function refreshUsage() {
    const generation = accountSyncGeneration.current;
    try {
      const response = await fetch("/api/usage");
      if (!response.ok || generation !== accountSyncGeneration.current) return;
      const usage = await response.json() as UsageStats;
      if (generation === accountSyncGeneration.current) setUsage(usage);
    } catch { /* usage display is optional */ }
  }

  useEffect(() => {
    if (!authChecking && (!authRequired || authenticated)) void refreshUsage();
  }, [authChecking, authRequired, authenticated]);
  useEffect(() => {
    if (authChecking || (authRequired && !authenticated) || historyLoaded.current) return;
    let cancelled = false;
    const generation = accountSyncGeneration.current;
    fetch("/api/conversations")
      .then(async (response) => {
        if (!response.ok) throw new Error("Не удалось загрузить историю");
        return response.json() as Promise<{ persistent?: boolean; conversations?: Array<{ id: string; title?: string; projectId?: string | null; messages: Message[]; updatedAt: number }> }>;
      })
      .then((data) => {
        if (cancelled || generation !== accountSyncGeneration.current) return;
        const remote = (data.conversations ?? []).filter((item) => typeof item.id === "string" && Array.isArray(item.messages));
        const localById = new Map(conversations.map((item) => [item.id, item]));
        const remoteIds = new Set(remote.map((item) => item.id));
        const merged = remote.map((item) => {
          const local = localById.get(item.id);
          const remoteUpdatedAt = Number(item.updatedAt) || 0;
          const preferLocal = Boolean(local && local.updatedAt > remoteUpdatedAt);
          const source = preferLocal ? local! : item;
          return {
            id: item.id,
            title: source.title || item.title || item.messages.find((message) => message.role === "user")?.content.slice(0, 38) || "Новый чат",
            updatedAt: preferLocal ? local!.updatedAt : remoteUpdatedAt || local?.updatedAt || Date.now(),
            messages: source.messages,
            ...(source.projectId ? { projectId: source.projectId } : item.projectId ? { projectId: item.projectId } : {})
          };
        });
        const mergedIds = new Set(merged.map((item) => item.id));
        for (const local of conversations) {
          if (!mergedIds.has(local.id)) merged.push(local);
        }
        merged.sort((a, b) => b.updatedAt - a.updatedAt);
        const mapped = merged.slice(0, 30);
        setConversations(mapped);
        const active = mapped.find((item) => item.id === activeConversationId);
        if (active) setMessages(active.messages);
        if (data.persistent === true) {
          const unsynced = mapped.filter((item) => !remoteIds.has(item.id) || (localById.get(item.id)?.updatedAt ?? 0) > (remote.find((entry) => entry.id === item.id)?.updatedAt ?? 0));
          for (const item of unsynced.slice(0, 8)) {
            if (cancelled || generation !== accountSyncGeneration.current) break;
            void fetch(`/api/conversations/${encodeURIComponent(item.id)}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: item.title, projectId: item.projectId ?? null, messages: item.messages })
            }).then((response) => {
              if (!response.ok) throw new Error("Не удалось сохранить локальный диалог");
            }).catch(() => {
              if (!cancelled && generation === accountSyncGeneration.current) setSyncWarning("Не удалось полностью синхронизировать локальную историю. Локальная копия сохранена.");
            });
          }
        }
      })
      .catch(() => {
        if (!cancelled && generation === accountSyncGeneration.current) setSyncWarning("Не удалось загрузить серверную историю. Локальная копия остаётся доступна, но синхронизация требует проверки.");
      })
      .finally(() => {
        if (!cancelled && generation === accountSyncGeneration.current) historyLoaded.current = true;
      });
    return () => { cancelled = true; };
  }, [authChecking, authRequired, authenticated, activeConversationId]);

  const activeDialogRef = imageDialogOpen ? imageDialogRef : settingsOpen ? settingsDialogRef : adminDialogRef;
  useEffect(() => {
    const dialog = activeDialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selector = "button:not([disabled]), input:not([type='file']):not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])";
    const getFocusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(selector)).filter((element) => element.offsetWidth > 0 || element.offsetHeight > 0 || element === document.activeElement);
    const focusable = getFocusable();
    (focusable[0] ?? dialog).focus();
    const onDialogKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = getFocusable();
      if (!items.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onDialogKeyDown);
    return () => {
      document.removeEventListener("keydown", onDialogKeyDown);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [imageDialogOpen, settingsOpen, adminDialogOpen]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (imageDialogOpen && !imageBusy) setImageDialogOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (adminDialogOpen) setAdminDialogOpen(false);
        else if (conversationSearchOpen) setConversationSearchOpen(false);
        else if (menuOpen) setMenuOpen(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      const isEditingText = Boolean(target?.matches("input, textarea, select, [contenteditable='true']"));
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !isEditingText && !imageDialogOpen && !settingsOpen && !adminDialogOpen) {
        event.preventDefault();
        composerInputRef.current?.focus();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        historySearchRef.current?.focus();
        return;
      }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setAdminDialogOpen(true);
        setAdminError("");
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [imageDialogOpen, imageBusy, settingsOpen, adminDialogOpen, conversationSearchOpen, menuOpen]);

  useEffect(() => {
    const generation = ++adminRequestGeneration.current;
    fetch("/api/admin/status").then((response) => response.ok ? response.json() : null)
      .then(async (data: { authenticated?: boolean } | null) => {
        if (generation !== adminRequestGeneration.current || !data?.authenticated) return;
        const response = await fetch("/api/admin/overview");
        if (!response.ok || generation !== adminRequestGeneration.current) return;
        const overview = await response.json() as AdminOverview;
        if (generation === adminRequestGeneration.current) setAdminOverview(overview);
      }).catch(() => undefined);
    return () => { adminRequestGeneration.current += 1; };
  }, []);

  async function unlockAdmin(event: FormEvent) {
    event.preventDefault();
    const generation = ++adminRequestGeneration.current;
    setAdminLoading(true);
    setAdminError("");
    try {
      const response = await fetch("/api/admin/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: adminCode })
      });
      const data = await response.json();
      if (generation !== adminRequestGeneration.current) return;
      if (!response.ok) throw new Error(data.error || "Не удалось открыть панель");
      const overviewResponse = await fetch("/api/admin/overview");
      if (generation !== adminRequestGeneration.current) return;
      if (!overviewResponse.ok) throw new Error("Не удалось загрузить данные панели");
      const overview = await overviewResponse.json() as AdminOverview;
      if (generation !== adminRequestGeneration.current) return;
      setAdminOverview(overview);
      setAdminCode("");
    } catch (error) {
      if (generation === adminRequestGeneration.current) {
        setAdminError(error instanceof Error ? error.message : "Ошибка доступа");
      }
    } finally {
      if (generation === adminRequestGeneration.current) setAdminLoading(false);
    }
  }

  async function lockAdmin() {
    adminRequestGeneration.current += 1;
    setAdminOverview(null);
    setAdminLoading(false);
    setAdminDialogOpen(false);
    await fetch("/api/admin/lock", { method: "POST" }).catch(() => undefined);
  }

  useEffect(() => {
    // Never persist account-scoped pins in a browser-wide cache.
    if (authChecking || accountMode) return;
    try { localStorage.setItem("deepai-pinned-conversations", JSON.stringify(pinnedConversationIds)); } catch { /* Optional preference */ }
  }, [authChecking, accountMode, pinnedConversationIds]);
  useEffect(() => {
    // Account projects are synchronized through the authenticated API.
    if (authChecking || accountMode) return;
    try { localStorage.setItem("deepai-projects", JSON.stringify(projects)); } catch { /* Optional preference */ }
  }, [authChecking, accountMode, projects]);
  useEffect(() => {
    if (authChecking || (authRequired && !authenticated) || projectsLoaded.current) return;
    let cancelled = false;
    const generation = accountSyncGeneration.current;
    fetch("/api/projects").then(async (response) => {
      if (!response.ok) throw new Error("Не удалось загрузить проекты");
      return response.json() as Promise<{ projects?: Project[]; persistent?: boolean }>;
    }).then((data) => {
      if (cancelled || generation !== accountSyncGeneration.current) return;
      projectsPersistent.current = data.persistent === true;
      const remoteProjects = data.projects ?? [];
      const mergedProjects = [
        ...remoteProjects,
        ...projects.filter((localProject) => !remoteProjects.some((remoteProject) => remoteProject.id === localProject.id))
      ];
      if (mergedProjects.length) setProjects(mergedProjects);
      if (projectsPersistent.current && mergedProjects.length > remoteProjects.length) {
        const generation = accountSyncGeneration.current;
        void fetch("/api/projects", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projects: mergedProjects }) })
          .then((response) => {
            if (!response.ok) throw new Error("Не удалось сохранить проекты");
            if (generation !== accountSyncGeneration.current) return;
            setSyncWarning((current) => current === "Не удалось синхронизировать проекты с сервером. Локальная копия сохранена." ? "" : current);
          })
          .catch(() => {
            if (generation === accountSyncGeneration.current) setSyncWarning("Не удалось синхронизировать проекты с сервером. Локальная копия сохранена.");
          });
      }
      projectsLoaded.current = true;
    }).catch(() => {
      if (!cancelled && generation === accountSyncGeneration.current) {
        setSyncWarning("Не удалось загрузить проекты с сервера. Локальная копия сохранена.");
        projectsLoaded.current = true;
      }
    });
    return () => { cancelled = true; };
  }, [authChecking, authRequired, authenticated]);
  useEffect(() => {
    if (!projectsLoaded.current || !projectsPersistent.current || (authRequired && !authenticated)) return;
    const generation = accountSyncGeneration.current;
    const timer = setTimeout(() => {
      if (generation !== accountSyncGeneration.current) return;
      void fetch("/api/projects", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projects }) })
        .then((response) => {
          if (!response.ok) throw new Error("Не удалось сохранить проекты");
          if (generation !== accountSyncGeneration.current) return;
          setSyncWarning((current) => current === "Не удалось синхронизировать проекты с сервером. Локальная копия сохранена." ? "" : current);
        })
        .catch(() => {
          if (generation === accountSyncGeneration.current) setSyncWarning("Не удалось синхронизировать проекты с сервером. Локальная копия сохранена.");
        });
    }, 500);
    return () => clearTimeout(timer);
  }, [projects, authRequired, authenticated]);
  useEffect(() => { if (shouldAutoScroll.current) { endRef.current?.scrollIntoView({ behavior: "smooth" }); setShowLatestButton(false); } }, [messages, busy]);
  useEffect(() => { shouldAutoScroll.current = true; endRef.current?.scrollIntoView({ behavior: "auto" }); }, [activeConversationId]);
  const normalizedConversationQuery = conversationSearchQuery.trim().toLocaleLowerCase();
  const conversationMatches = normalizedConversationQuery
    ? messages.reduce<number[]>((matches, message, index) => {
        if (message.content.toLocaleLowerCase().includes(normalizedConversationQuery)) matches.push(index);
        return matches;
      }, [])
    : [];
  useEffect(() => {
    if (!normalizedConversationQuery) {
      setConversationSearchIndex(-1);
      return;
    }
    const firstMatch = messages.findIndex((message) => message.content.toLocaleLowerCase().includes(normalizedConversationQuery));
    setConversationSearchIndex(firstMatch);
    if (firstMatch >= 0) messageRefs.current.get(firstMatch)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [normalizedConversationQuery, messages]);
  useEffect(() => {
    if (temporaryChat) return;
    setConversations((current) => {
      const firstUserMessage = messages.find((message) => message.role === "user")?.content ?? "";
      const existing = current.find((item) => item.id === activeConversationId);
      const conversation: Conversation = { id: activeConversationId, title: existing?.title && existing.title !== "Новый чат" ? existing.title : (firstUserMessage ? firstUserMessage.slice(0, 38) : "Новый чат"), updatedAt: Date.now(), messages, ...(existing?.projectId ? { projectId: existing.projectId } : {}) };
      return [conversation, ...current.filter((item) => item.id !== activeConversationId)].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30);
    });
  }, [messages, activeConversationId, temporaryChat]);
  useEffect(() => {
    // Account-backed sessions keep their data on the server. Do not mirror
    // one account's conversations into shared browser storage.
    if (authChecking || accountMode) return;
    try {
      localStorage.setItem("deepai-conversations", JSON.stringify(conversations));
      if (!temporaryChat) {
        localStorage.setItem("deepai-active-conversation", activeConversationId);
        localStorage.setItem("deepai-chat-history", JSON.stringify(messages));
      }
    } catch { /* storage may be unavailable */ }
  }, [authChecking, accountMode, conversations, activeConversationId, messages, temporaryChat]);
  function persistConversation(active: Conversation) {
    // Serialize writes so a slower, older request can never overwrite a newer snapshot.
    const generation = historyWriteGeneration.current;
    historyWriteQueue.current = historyWriteQueue.current.catch(() => undefined).then(async () => {
      if (generation !== historyWriteGeneration.current) return;
      const response = await fetch(`/api/conversations/${encodeURIComponent(active.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: active.title, projectId: active.projectId ?? null, messages: active.messages })
      });
      if (!response.ok) throw new Error("Не удалось сохранить историю на сервере");
      const data = await response.json() as { persistent?: boolean };
      if (generation !== historyWriteGeneration.current) return;
      setSyncWarning((current) => data.persistent === false
        ? "История пока хранится только на этом устройстве: постоянная база данных не подключена."
        : current === "Не удалось синхронизировать историю с сервером. Изменения остались в локальной копии." ? "" : current);
    }).catch(() => {
      if (generation === historyWriteGeneration.current) {
        setSyncWarning("Не удалось синхронизировать историю с сервером. Изменения остались в локальной копии.");
      }
    });
  }

  useEffect(() => {
    if (temporaryChat || !historyLoaded.current || (authRequired && !authenticated)) return;
    const active = conversations.find((item) => item.id === activeConversationId);
    if (!active) return;
    if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
    historySaveTimer.current = setTimeout(() => {
      historySaveTimer.current = null;
      persistConversation(active);
    }, 900);
    return () => {
      // Switching chats or unmounting must not discard the last debounced snapshot.
      if (historySaveTimer.current) {
        clearTimeout(historySaveTimer.current);
        historySaveTimer.current = null;
        persistConversation(active);
      }
    };
  }, [conversations, activeConversationId, authRequired, authenticated, temporaryChat]);

  async function send(text = draft, replaceLast = false, historyOverride?: Message[]) {
    const sourceMessages = historyOverride ?? messages;
    const value = text.trim();
    if ((!replaceLast && !value && pendingFiles.length === 0) || busy) return;
    const userMessage: Message = {
      role: "user",
      content: value || "Проанализируй, пожалуйста, прикреплённые файлы.",
      ...(pendingFiles.some((item) => item.kind === "file") ? { files: pendingFiles.filter((item) => item.kind === "file").map((item) => ({ filename: item.name, data: item.data })) } : {}),
      ...(pendingFiles.some((item) => item.kind === "image") ? { images: pendingFiles.filter((item) => item.kind === "image").map((item) => item.data) } : {})
    };
    const lastUserIndex = replaceLast ? sourceMessages.map((message) => message.role).lastIndexOf("user") : -1;
    if (replaceLast && lastUserIndex < 0) return;
    const next = replaceLast ? sourceMessages.slice(0, lastUserIndex + 1) : [...sourceMessages, userMessage];
    shouldAutoScroll.current = true;
    setMessages(next);
    setDraft("");
    setPendingFiles([]);
    setBusy(true);
    const requestGeneration = accountSyncGeneration.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    const assistantMessage: Message = { role: "assistant", content: "", ...(thinkingModeEnabled ? { thinkingMode: true } : {}) };
    setMessages([...next, assistantMessage]);
    try {
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
        body: JSON.stringify({ messages: next.slice(-60).filter((message) => message && (message.role === "user" || message.role === "assistant") && typeof message.content === "string" && (message.content.trim().length > 0 || Boolean(message.images?.length) || Boolean(message.files?.length))).map((message) => ({ role: message.role, content: message.content, ...(message.role === "user" && message.images?.length ? { images: message.images } : {}), ...(message.role === "user" && message.files?.length ? { files: message.files } : {}) })), ...(webSearchEnabled ? { webSearch: true } : {}), ...(codeInterpreterEnabled ? { codeInterpreter: true } : {}), ...(thinkingModeEnabled ? { thinkingMode: true } : {}) }),
        signal: controller.signal
      });
      if (requestGeneration !== accountSyncGeneration.current) return;
      if (!response.ok) {
        if (response.status === 401) setAuthenticated(false);
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Ошибка сервера");
      }
      if (!response.body) throw new Error("Браузер не поддерживает потоковые ответы");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      let hasRenderedFirstChunk = false;
      let renderTimer: ReturnType<typeof setTimeout> | null = null;

      // Render the first provider chunk immediately so the answer visibly starts
      // as soon as possible. Batch subsequent chunks to avoid excessive Markdown
      // re-renders while preserving the complete final answer.
      const flushAnswer = (final = false) => {
        if (renderTimer !== null) {
          clearTimeout(renderTimer);
          renderTimer = null;
        }
        const parsedAnswer = thinkingModeEnabled ? splitThinkingSummary(answer, final) : { content: answer, summary: "", pending: false };
        const finalContent = final && thinkingModeEnabled && parsedAnswer.summary && !parsedAnswer.content
          ? "Анализ завершён, но модель не сформировала итоговый ответ. Попробуйте повторить запрос."
          : parsedAnswer.content;
        if (requestGeneration === accountSyncGeneration.current && (finalContent || parsedAnswer.summary || parsedAnswer.pending)) {
          setMessages([...next, { role: "assistant", content: finalContent, ...(thinkingModeEnabled ? { thinkingMode: true, ...(parsedAnswer.summary ? { reasoningSummary: parsedAnswer.summary } : {}) } : {}) }]);
        }
      };

      const processLine = (line: string) => {
        if (requestGeneration !== accountSyncGeneration.current || !line.startsWith("data: ")) return;
        const payload = JSON.parse(line.slice(6)) as { delta?: string; error?: string };
        if (payload.error) throw new Error(payload.error);
        if (payload.delta) {
          answer += payload.delta;
          if (!hasRenderedFirstChunk) {
            hasRenderedFirstChunk = true;
            flushAnswer();
          } else if (renderTimer === null) {
            renderTimer = setTimeout(flushAnswer, 40);
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (requestGeneration !== accountSyncGeneration.current || done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) processLine(line.trimEnd());
      }
      buffer += decoder.decode();
      if (requestGeneration !== accountSyncGeneration.current) return;
      if (buffer.trim()) processLine(buffer.trimEnd());
      flushAnswer(true);
      if (!answer.trim()) setMessages([...next, { role: "assistant", content: "Модель вернула пустой ответ. Попробуйте ещё раз." }]);
    } catch (error) {
      if (requestGeneration === accountSyncGeneration.current && !(error instanceof Error && error.name === "AbortError")) {
        const reason = error instanceof Error ? error.message : "Неизвестная ошибка";
        setMessages((current) => current.map((message, index) => index === current.length - 1 && message.role === "assistant" ? { ...message, content: message.content ? `${message.content}

_Ошибка: ${reason}_` : `Не получилось получить ответ: ${reason}` } : message));
      }
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      if (requestGeneration === accountSyncGeneration.current) {
        setBusy(false);
        void refreshUsage();
      }
    }
  }

  async function attachFiles(fileList: FileList | null) {
    if (!fileList) return;
    const generation = accountSyncGeneration.current;
    const selected = Array.from(fileList);
    const additions: PendingAttachment[] = [];
    let documentCount = pendingFiles.filter((item) => item.kind === "file").length;
    for (const file of selected) {
      if (generation !== accountSyncGeneration.current) return;
      const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
      const isDocument = SUPPORTED_FILE_EXTENSIONS.includes(extension);
      if (!isDocument || !isSupportedFile(file.name, file.type)) {
        setAttachmentError("Этот формат пока не поддерживается. Можно прикреплять документы, таблицы, презентации, текстовые файлы, код и ZIP-архивы.");
        continue;
      }
      const maxFileSize = extension === "apk" || extension === "exe" ? 100 * 1024 * 1024 : 4 * 1024 * 1024;
      if (file.size > maxFileSize) {
        setAttachmentError(`Размер ${file.name} превышает лимит ${extension === "apk" || extension === "exe" ? "100" : "4"} МиБ.`);
        continue;
      }
      if (isDocument && documentCount >= 4) {
        setAttachmentError("К одному сообщению можно прикрепить не более четырёх файлов.");
        continue;
      }
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (generation !== accountSyncGeneration.current) return;
      if (!data) {
        setAttachmentError("Не удалось прочитать один из файлов.");
        continue;
      }
      additions.push({ name: file.name, data, kind: "file" });
      documentCount += 1;
    }
    setPendingFiles((current) => [...current, ...additions]);
    if (additions.length) setAttachmentError("");
  }

  function stopGeneration() {
    activeRequest.current?.abort();
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    setAuthError("");
    try {
      const response = await fetch(accountMode && authMode === "register" ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accountMode ? { email, password } : { password })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось войти");
      // Account-scoped data must come from the authenticated account, never from
      // the previous anonymous visitor or another account on this browser.
      if (accountMode) {
        // A successful account switch invalidates requests from the prior session.
        activeRequest.current?.abort();
        historyWriteGeneration.current += 1;
        accountSyncGeneration.current += 1;
        if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
        historyLoaded.current = false;
        projectsLoaded.current = false;
        projectsPersistent.current = false;
        preferencesLoaded.current = false;
        preferencesPersistent.current = false;
        setConversations([]);
        setProjects([]);
        setSelectedProjectId(null);
        setPinnedConversationIds([]);
        setMessages([]);
        setHistoryQuery("");
        setConversationSearchQuery("");
        setConversationSearchOpen(false);
        setPendingFiles([]);
        setDraft("");
        setTemporaryChat(false);
        setActiveConversationId(crypto.randomUUID());
        setTheme("dark");
        setSyncWarning("");
        try {
          localStorage.removeItem("deepai-conversations");
          localStorage.removeItem("deepai-chat-history");
          localStorage.removeItem("deepai-projects");
          localStorage.removeItem("deepai-pinned-conversations");
          localStorage.removeItem("deepai-active-conversation");
          localStorage.removeItem("deepai-theme");
        } catch { /* Local cache may be unavailable */ }
      }
      setAuthenticated(true);
      setPassword("");
      setEmail("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Ошибка входа");
    }
  }

  async function deleteConversation(id: string) {
    const generation = accountSyncGeneration.current;
    try {
      const response = await fetch("/api/conversations/" + encodeURIComponent(id), { method: "DELETE" });
      if (generation !== accountSyncGeneration.current) return;
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error || "Не удалось удалить диалог с сервера");
      }
      setConversations((current) => current.filter((item) => item.id !== id));
      setPinnedConversationIds((current) => current.filter((item) => item !== id));
      if (activeConversationId === id) {
        setActiveConversationId(crypto.randomUUID());
        setMessages([]);
      }
      setSyncWarning("");
    } catch (error) {
      if (generation === accountSyncGeneration.current) {
        setSyncWarning(error instanceof Error ? error.message : "Не удалось удалить диалог. Попробуйте ещё раз.");
      }
    }
  }

  function regenerateAssistant(index: number) {
    if (busy || messages[index]?.role !== "assistant") return;
    const precedingUserIndex = messages.slice(0, index).map((message) => message.role).lastIndexOf("user");
    if (precedingUserIndex < 0) return;
    void send("", true, messages.slice(0, precedingUserIndex + 1));
  }

  function branchFromMessage(index: number) {
    const branchMessages = messages.slice(0, index + 1);
    setTemporaryChat(false);
    setActiveConversationId(crypto.randomUUID());
    setMessages(branchMessages);
    setMenuOpen(false);
  }

  function editUserMessage(index: number) {
    const message = messages[index];
    if (!message || message.role !== "user" || busy) return;
    setDraft(message.content);
    setPendingFiles([
      ...(message.files ?? []).map((file) => ({ name: file.filename, data: file.data, kind: "file" as const })),
      ...(message.images ?? []).map((data, imageIndex) => ({ name: `image-${imageIndex + 1}`, data, kind: "image" as const }))
    ]);
    setMessages(messages.slice(0, index));
  }

  function togglePinnedConversation(id: string) {
    setPinnedConversationIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [id, ...current]);
  }

  function createProject() {
    const name = window.prompt("Название проекта");
    if (!name?.trim()) return;
    const project = { id: crypto.randomUUID(), name: name.trim().slice(0, 60), createdAt: Date.now() };
    setProjects((current) => [project, ...current]);
    setSelectedProjectId(project.id);
  }

  function renameConversation(id: string) {
    const current = conversations.find((item) => item.id === id);
    if (!current) return;
    const title = window.prompt("Новое название диалога", current.title);
    if (title?.trim()) setConversations((items) => items.map((item) => item.id === id ? { ...item, title: title.trim().slice(0, 80) } : item));
  }

  function renameProject(id: string) {
    const project = projects.find((item) => item.id === id);
    if (!project) return;
    const name = window.prompt("Новое название проекта", project.name);
    if (name?.trim()) setProjects((items) => items.map((item) => item.id === id ? { ...item, name: name.trim().slice(0, 60) } : item));
  }

  function deleteProject(id: string) {
    if (!window.confirm("Удалить проект? Диалоги останутся в истории.")) return;
    setProjects((items) => items.filter((item) => item.id !== id));
    setConversations((items) => items.map((item) => item.projectId === id ? { ...item, projectId: undefined } : item));
    if (selectedProjectId === id) setSelectedProjectId(null);
  }

  function moveActiveConversationToProject() {
    if (!selectedProjectId) return;
    setConversations((items) => items.map((item) => item.id === activeConversationId ? { ...item, projectId: selectedProjectId } : item));
  }

  useEffect(() => {
    // Account themes are persisted through /api/preferences, not shared local storage.
    if (authChecking || accountMode) return;
    try { localStorage.setItem("deepai-theme", theme); } catch { /* Optional preference */ }
  }, [authChecking, accountMode, theme]);
  useEffect(() => {
    if (authChecking || (authRequired && !authenticated)) return;
    let cancelled = false;
    const generation = accountSyncGeneration.current;
    fetch("/api/preferences").then(async (response) => {
      if (!response.ok) throw new Error("Не удалось загрузить настройки");
      return response.json() as Promise<{ theme?: string; pinnedConversationIds?: string[]; persistent?: boolean }>;
    }).then((data) => {
      if (cancelled || generation !== accountSyncGeneration.current) return;
      preferencesPersistent.current = data.persistent === true;
      if (preferencesPersistent.current) {
        if (data.theme === "dark" || data.theme === "light") setTheme(data.theme);
        setPinnedConversationIds(Array.isArray(data.pinnedConversationIds) ? data.pinnedConversationIds.filter((id): id is string => typeof id === "string") : []);
      }
    }).catch(() => {
      if (!cancelled && generation === accountSyncGeneration.current) setSyncWarning("Не удалось загрузить настройки с сервера. Используются настройки этого устройства.");
    }).finally(() => {
      if (!cancelled && generation === accountSyncGeneration.current) preferencesLoaded.current = true;
    });
    return () => { cancelled = true; };
  }, [authChecking, authRequired, authenticated]);

  useEffect(() => {
    if (!preferencesLoaded.current || !preferencesPersistent.current || (authRequired && !authenticated)) return;
    const generation = accountSyncGeneration.current;
    const timer = setTimeout(() => {
      if (generation !== accountSyncGeneration.current) return;
      void fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme, pinnedConversationIds })
      }).then((response) => {
        if (!response.ok) throw new Error("Не удалось сохранить настройки");
        if (generation !== accountSyncGeneration.current) return;
        setSyncWarning((current) => current === "Не удалось синхронизировать настройки с сервером. Локальные настройки сохранены." ? "" : current);
      }).catch(() => {
        if (generation === accountSyncGeneration.current) setSyncWarning("Не удалось синхронизировать настройки с сервером. Локальные настройки сохранены.");
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [theme, pinnedConversationIds, authRequired, authenticated]);


  function exportCurrentConversation() {
    if (!messages.length) return;
    const saved = conversations.find((item) => item.id === activeConversationId);
    const firstUserMessage = messages.find((message) => message.role === "user")?.content ?? "";
    const title = saved?.title || firstUserMessage.slice(0, 60) || "Новый диалог";
    const lines = [
      "# " + title,
      "",
      "Экспортировано из DeepAi · " + new Date().toLocaleString("ru-RU"),
      "",
      ...messages.flatMap((message) => {
        const heading = message.role === "user" ? "## Вы" : "## DeepAi";
        const attachments = [
          ...(message.files ?? []).map((file) => "- Вложение: " + file.filename),
          ...(message.images ?? []).map((_, index) => "- Прикреплённое изображение " + (index + 1))
        ];
        return [heading, "", message.content, ...(attachments.length ? ["", ...attachments] : []), ""];
      })
    ];
    const safeName = title.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, "-").replace(/^-|-$/g, "").slice(0, 48) || "dialog";
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `deepai-${safeName}.md`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportData() {
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      conversations,
      projects,
      pinnedConversationIds,
      preferences: { theme }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `deepai-export-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function importData(file: File | undefined) {
    if (!file) return;
    if (accountMode && !historyLoaded.current) {
      window.alert("Дождитесь завершения загрузки серверной истории, затем повторите импорт.");
      if (importInputRef.current) importInputRef.current.value = "";
      return;
    }
    const generation = accountSyncGeneration.current;
    if (file.size > 5 * 1024 * 1024) {
      window.alert("Файл импорта слишком большой. Максимальный размер — 5 МиБ.");
      return;
    }
    let syncedConversations = 0;
    let localImportApplied = false;
    try {
      const fileText = await file.text();
      if (generation !== accountSyncGeneration.current) return;
      const parsed: unknown = JSON.parse(fileText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Неверный формат файла");
      const data = parsed as Record<string, unknown>;
      if (data.schemaVersion !== undefined && data.schemaVersion !== 1) throw new Error("Версия файла DeepAi не поддерживается");
      if (!Array.isArray(data.conversations) || !Array.isArray(data.projects)) throw new Error("В файле не найдены диалоги и проекты");
      // Keep imported identifiers and fields compatible with the server API schemas.
      const isUuid = (value: unknown): value is string =>
        typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
      let removedAttachments = 0;
      let skippedMessages = 0;
      const importedConversations = data.conversations.flatMap((item): Conversation[] => {
        if (!item || typeof item !== "object" ||
            !isUuid(item.id) ||
            typeof item.title !== "string" || !item.title.trim() || item.title.length > 80 ||
            typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt) || item.updatedAt <= 0 ||
            !Array.isArray(item.messages) || item.messages.length > 60 ||
            (item.projectId !== undefined && item.projectId !== null && !isUuid(item.projectId))) return [];
        const messages: Message[] = [];
        for (const rawMessage of item.messages) {
          const normalized = normalizeImportMessage(rawMessage);
          if (!normalized) { skippedMessages++; continue; }
          messages.push(normalized.message);
          removedAttachments += normalized.removedAttachments;
        }
        return messages.length ? [{
          id: item.id,
          title: item.title.trim(),
          updatedAt: item.updatedAt,
          messages,
          ...(item.projectId ? { projectId: item.projectId } : {})
        }] : [];
      }).slice(0, 30);
      const importedProjects = data.projects.filter((item): item is Project =>
        item !== null && typeof item === "object" &&
        isUuid(item.id) &&
        typeof item.name === "string" && item.name.trim().length > 0 && item.name.trim().length <= 60 &&
        typeof item.createdAt === "number" && Number.isSafeInteger(item.createdAt) && item.createdAt > 0
      ).slice(0, 100);
      if (data.conversations.length > 0 && importedConversations.length === 0) throw new Error("В файле нет корректных диалогов");
      if (data.projects.length > 0 && importedProjects.length === 0) throw new Error("В файле нет корректных проектов");
      setConversations((current) => {
        const merged = new Map(current.map((item) => [item.id, item]));
        for (const item of importedConversations) merged.set(item.id, item);
        return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30);
      });
      const importedActiveConversation = importedConversations.find((item) => item.id === activeConversationId);
      if (importedActiveConversation) setMessages(importedActiveConversation.messages);
      setProjects((current) => {
        const merged = new Map(current.map((item) => [item.id, item]));
        for (const item of importedProjects) merged.set(item.id, item);
        return [...merged.values()].slice(0, 100);
      });
      if (Array.isArray(data.pinnedConversationIds)) {
        const importedPins = data.pinnedConversationIds.filter((id): id is string => typeof id === "string" && importedConversations.some((item) => item.id === id));
        setPinnedConversationIds((current) => [...new Set([...current, ...importedPins])].slice(0, 30));
      }
      localImportApplied = true;
      let serverHistoryTemporary = false;
      if (accountMode && historyLoaded.current) {
        for (const conversation of importedConversations) {
          if (generation !== accountSyncGeneration.current) return;
          const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: conversation.title,
              projectId: conversation.projectId ?? null,
              messages: conversation.messages
            })
          });
          if (generation !== accountSyncGeneration.current) return;
          if (!response.ok) throw new Error("Не удалось сохранить импортированную историю на сервере");
          const result = await response.json() as { persistent?: boolean };
          if (result.persistent === false) serverHistoryTemporary = true;
          syncedConversations++;
        }
        if (serverHistoryTemporary) {
          setSyncWarning("Импортированная история сохранена только во временном хранилище сервера. Постоянная база данных не подключена.");
        } else if (syncedConversations) {
          setSyncWarning("");
        }
      }
      const preferences = data.preferences;
      if (preferences && typeof preferences === "object" && !Array.isArray(preferences)) {
        const importedPreferences = preferences as Record<string, unknown>;
        const importedTheme = importedPreferences.theme;
        if (importedTheme === "dark" || importedTheme === "light") setTheme(importedTheme);
      }
      const cleanupNotice = removedAttachments || skippedMessages
        ? " Удалено неподдерживаемых вложений: " + removedAttachments + "; пропущено пустых или некорректных сообщений: " + skippedMessages + "."
        : "";
      const syncNotice = accountMode && importedConversations.length
        ? " На сервер отправлено диалогов: " + syncedConversations + "."
        : "";
      window.alert("Импорт завершён. Диалогов: " + importedConversations.length + ", проектов: " + importedProjects.length + ". Совпадающие ID обновлены." + syncNotice + cleanupNotice);
      setSettingsOpen(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось прочитать файл импорта.";
      window.alert(localImportApplied
        ? "Данные добавлены в интерфейс, но синхронизация остановилась после сохранения " + syncedConversations + " диалогов на сервере. " + message + " Проверьте историю перед повторным импортом."
        : "Не удалось импортировать данные: " + message);
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
    }
  }

  function clearLocalHistory() {
    if (!window.confirm("Удалить локальную историю, проекты и закрепления на этом устройстве? Это действие нельзя отменить.")) return;
    setConversations([]);
    setProjects([]);
    setPinnedConversationIds([]);
    setMessages([]);
    setActiveConversationId(crypto.randomUUID());
    try {
      localStorage.removeItem("deepai-conversations");
      localStorage.removeItem("deepai-chat-history");
      localStorage.removeItem("deepai-projects");
      localStorage.removeItem("deepai-pinned-conversations");
      localStorage.removeItem("deepai-active-conversation");
    } catch { /* Storage may be unavailable */ }
    setSettingsOpen(false);
  }

  async function logout() {
    const generation = accountSyncGeneration.current;
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (generation !== accountSyncGeneration.current) return;
      if (!response.ok) throw new Error("Не удалось завершить сеанс");
      // Do not invalidate in-flight work until the server confirms logout.
      historyWriteGeneration.current += 1;
      accountSyncGeneration.current += 1;
      activeRequest.current?.abort();
      if (accountMode) {
        if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
        historyLoaded.current = false;
        projectsLoaded.current = false;
        projectsPersistent.current = false;
        preferencesLoaded.current = false;
        preferencesPersistent.current = false;
        setConversations([]);
        setProjects([]);
        setSelectedProjectId(null);
        setPinnedConversationIds([]);
        setMessages([]);
        setHistoryQuery("");
        setConversationSearchQuery("");
        setConversationSearchOpen(false);
        setPendingFiles([]);
        setDraft("");
        setPassword("");
        setTemporaryChat(false);
        setActiveConversationId(crypto.randomUUID());
        setTheme("dark");
        try {
          localStorage.removeItem("deepai-conversations");
          localStorage.removeItem("deepai-chat-history");
          localStorage.removeItem("deepai-projects");
          localStorage.removeItem("deepai-pinned-conversations");
          localStorage.removeItem("deepai-active-conversation");
          localStorage.removeItem("deepai-theme");
        } catch { /* Local cache may be unavailable */ }
      }
      setAuthenticated(false);
      setAccountEmail("");
    } catch (error) {
      if (generation === accountSyncGeneration.current) {
        setAttachmentError(error instanceof Error ? error.message : "Не удалось завершить сеанс. Проверьте подключение.");
      }
    }
  }

  async function deleteAccount(event: FormEvent) {
    event.preventDefault();
    const generation = accountSyncGeneration.current;
    if (!window.confirm("Удалить аккаунт DeepAi вместе со всей серверной историей, проектами и настройками? Это действие необратимо.")) return;
    setAccountBusy(true);
    setAccountMessage("");
    try {
      const response = await fetch("/api/auth/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: deleteAccountPassword })
      });
      const data = await response.json();
      if (generation !== accountSyncGeneration.current) return;
      if (!response.ok) throw new Error(data.error || "Не удалось удалить аккаунт");
      setDeleteAccountPassword("");
      setCurrentAccountPassword("");
      setNewAccountPassword("");
      // Account deletion already revoked the session on the server. Invalidate
      // pending work immediately instead of making a second logout request.
      historyWriteGeneration.current += 1;
      accountSyncGeneration.current += 1;
      activeRequest.current?.abort();
      if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
      setSettingsOpen(false);
      // Keep the UI signed out even if local cleanup encounters an issue.
      setAuthenticated(false);
      setAccountEmail("");
      setConversations([]);
      setProjects([]);
      setSelectedProjectId(null);
      setPinnedConversationIds([]);
      setMessages([]);
      setHistoryQuery("");
      setConversationSearchQuery("");
      setConversationSearchOpen(false);
      setPendingFiles([]);
      setDraft("");
      setActiveConversationId(crypto.randomUUID());
      setTheme("dark");
      historyLoaded.current = false;
      projectsLoaded.current = false;
      projectsPersistent.current = false;
      preferencesLoaded.current = false;
      preferencesPersistent.current = false;
      try {
        localStorage.removeItem("deepai-conversations");
        localStorage.removeItem("deepai-chat-history");
        localStorage.removeItem("deepai-projects");
        localStorage.removeItem("deepai-pinned-conversations");
        localStorage.removeItem("deepai-active-conversation");
        localStorage.removeItem("deepai-theme");
      } catch { /* Local cache may be unavailable */ }
      window.alert("Аккаунт и его серверные данные удалены.");
    } catch (error) {
      if (generation === accountSyncGeneration.current) {
        setAccountMessage(error instanceof Error ? error.message : "Ошибка удаления аккаунта");
      }
    } finally {
      if (generation === accountSyncGeneration.current) setAccountBusy(false);
    }
  }

  async function changeAccountPassword(event: FormEvent) {
    event.preventDefault();
    const generation = accountSyncGeneration.current;
    if (newAccountPassword !== confirmNewAccountPassword) {
      setAccountMessage("Новый пароль и подтверждение не совпадают.");
      return;
    }
    setAccountBusy(true);
    setAccountMessage("");
    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: currentAccountPassword, newPassword: newAccountPassword })
      });
      const data = await response.json();
      if (generation !== accountSyncGeneration.current) return;
      if (!response.ok) throw new Error(data.error || "Не удалось изменить пароль");
      setCurrentAccountPassword("");
      setNewAccountPassword("");
      setConfirmNewAccountPassword("");
      setAccountMessage("Пароль успешно изменён.");
    } catch (error) {
      if (generation === accountSyncGeneration.current) {
        setAccountMessage(error instanceof Error ? error.message : "Ошибка изменения пароля");
      }
    } finally {
      if (generation === accountSyncGeneration.current) setAccountBusy(false);
    }
  }

  async function copyMessage(content: string) {
    const generation = accountSyncGeneration.current;
    try {
      await navigator.clipboard.writeText(content);
      if (generation !== accountSyncGeneration.current) return;
      setCopiedMessage(content);
      window.setTimeout(() => setCopiedMessage((current) => current === content ? "" : current), 1800);
    } catch {
      if (generation === accountSyncGeneration.current) setAttachmentError("Не удалось скопировать ответ. Проверьте разрешение буфера обмена.");
    }
  }

  async function generateImage(event: FormEvent) {
    event.preventDefault();
    const generation = accountSyncGeneration.current;
    const prompt = imagePrompt.trim();
    if (!prompt || imageBusy) return;
    setImageBusy(true);
    setImageError("");
    setGeneratedImage("");
    try {
      const response = await fetch("/api/images/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ prompt })
      });
      const data = await response.json().catch(() => ({})) as { image?: unknown; error?: unknown; retryAfterSeconds?: unknown };
      if (generation !== accountSyncGeneration.current) return;
      if (!response.ok) {
        const message = typeof data.error === "string" ? data.error : "Не удалось создать изображение";
        if (response.status === 429) {
          const bodyRetry = typeof data.retryAfterSeconds === "number" ? data.retryAfterSeconds : 0;
          const headerRetry = Number(response.headers.get("Retry-After")) || 0;
          const retryAfter = Math.max(0, Math.ceil(bodyRetry || headerRetry));
          if (retryAfter > 0) setImageRetryAfter(retryAfter);
        }
        if (response.status === 401) setAuthenticated(false);
        throw new Error(message);
      }
      if (typeof data.image !== "string" || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data.image)) {
        throw new Error("Сервис вернул изображение в неподдерживаемом формате");
      }
      setImageRetryAfter(0);
      setGeneratedImage(data.image);
    } catch (error) {
      if (generation === accountSyncGeneration.current) setImageError(error instanceof Error ? error.message : "Ошибка генерации");
    } finally {
      if (generation === accountSyncGeneration.current) setImageBusy(false);
    }
  }

  function navigateConversationSearch(direction: number) {
    if (!conversationMatches.length) return;
    const currentPosition = conversationMatches.indexOf(conversationSearchIndex);
    const nextPosition = (currentPosition + direction + conversationMatches.length) % conversationMatches.length;
    const nextMessageIndex = conversationMatches[nextPosition];
    setConversationSearchIndex(nextMessageIndex);
    messageRefs.current.get(nextMessageIndex)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  if (authChecking) return <main className="auth-screen"><div className="auth-card">Подключение к DeepAi…</div></main>;
  if (authRequired && !authenticated) return <main className="auth-screen">
    <form className="auth-card" onSubmit={login}>
      <div className="brand-mark"><span className="brand-glyph" aria-hidden="true" /></div>
      <h1>{accountMode ? (authMode === "register" ? "Создайте аккаунт DeepAi" : "С возвращением") : "Добро пожаловать в DeepAi"}</h1>
      <p>{accountMode ? "Войдите в личный аккаунт или зарегистрируйтесь, чтобы сохранять свои диалоги." : "Введите пароль доступа, чтобы продолжить."}</p>
      {accountMode && <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Электронная почта" required />}
      <input type="password" autoComplete={authMode === "register" ? "new-password" : "current-password"} minLength={accountMode && authMode === "register" ? 10 : undefined} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={accountMode ? "Пароль (не менее 10 символов)" : "Пароль доступа"} required />
      {authError && <div className="auth-error">{authError}</div>}
      <button type="submit" disabled={!password.trim() || (accountMode && !email.trim())}>{accountMode && authMode === "register" ? "Создать аккаунт" : "Войти"}</button>
      {accountMode && <button className="auth-toggle" type="button" onClick={() => { setAuthMode(authMode === "login" ? "register" : "login"); setAuthError(""); }}>{authMode === "login" ? "Создать новый аккаунт" : "У меня уже есть аккаунт"}</button>}
    </form>
  </main>;

  const visibleConversations = conversations
    .filter((conversation) => !selectedProjectId || conversation.projectId === selectedProjectId)
    .filter((conversation) => !historyQuery.trim() || conversation.title.toLowerCase().includes(historyQuery.trim().toLowerCase()) || conversation.messages.some((message) => message.content.toLowerCase().includes(historyQuery.trim().toLowerCase())))
    .sort((a, b) => Number(pinnedConversationIds.includes(b.id)) - Number(pinnedConversationIds.includes(a.id)) || b.updatedAt - a.updatedAt);

  return <main className={"shell " + (temporaryChat ? "temporary-mode " : "") + (theme === "light" ? "theme-light" : "")}>
    <aside id="deepai-sidebar" className={`sidebar ${menuOpen ? "open" : ""}`}>
      <div className="brand"><div className="brand-mark"><span className="brand-glyph" aria-hidden="true" /></div><span>Deep<span className="accent">Ai</span></span></div>
      <button className="new-chat" onClick={() => { setTemporaryChat(false); setActiveConversationId(crypto.randomUUID()); setMessages([]); setMenuOpen(false); }}><Plus size={17} /> Новый чат</button>
      <button className="temporary-chat" onClick={() => { setTemporaryChat(true); setActiveConversationId(crypto.randomUUID()); setMessages([]); setMenuOpen(false); }}><Square size={14} /> Временный чат</button>
      <div className="history-search"><Search size={14}/><input ref={historySearchRef} value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="Поиск по истории" aria-label="Поиск по истории диалогов"/></div>
      <div className="projects-heading"><span>Проекты</span><button type="button" onClick={createProject} aria-label="Создать проект"><FolderPlus size={14}/></button></div>
      <div className="project-list"><button type="button" className={"project-link " + (!selectedProjectId ? "active" : "")} onClick={() => { setSelectedProjectId(null); setMenuOpen(false); }}>Все диалоги</button>{projects.map((project) => <div className="project-row" key={project.id}><button type="button" className={"project-link " + (selectedProjectId === project.id ? "active" : "")} onClick={() => { setSelectedProjectId(project.id); setMenuOpen(false); }}><Folder size={13}/><span>{project.name}</span></button><button type="button" className="project-action" onClick={() => renameProject(project.id)} aria-label="Переименовать проект"><Pencil size={12}/></button><button type="button" className="project-action" onClick={() => deleteProject(project.id)} aria-label="Удалить проект"><Trash2 size={12}/></button></div>)}</div>
      {selectedProjectId && <button type="button" className="add-to-project" onClick={moveActiveConversationToProject} disabled={!messages.length}>Переместить текущий чат в проект</button>}
      <div className="conversation-list">
        {visibleConversations.map((conversation, index) => {
          const group = `${pinnedConversationIds.includes(conversation.id) ? "Закреплённые · " : ""}${conversationDateGroup(conversation.updatedAt)}`;
          const previous = index ? visibleConversations[index - 1] : null;
          const previousGroup = previous ? `${pinnedConversationIds.includes(previous.id) ? "Закреплённые · " : ""}${conversationDateGroup(previous.updatedAt)}` : "";
          return <Fragment key={conversation.id}>{group !== previousGroup && <div className="conversation-date-label">{group}</div>}<div className="conversation-row">
          <button className={"conversation-link " + (conversation.id === activeConversationId ? "active" : "")} onClick={() => { setTemporaryChat(false); setActiveConversationId(conversation.id); setMessages(conversation.messages); setMenuOpen(false); }}><span>{conversation.title}</span></button>
          <button className="conversation-action" onClick={() => renameConversation(conversation.id)} aria-label="Переименовать диалог"><Pencil size={12}/></button>
          <button className={"conversation-action " + (pinnedConversationIds.includes(conversation.id) ? "pinned" : "")} onClick={() => togglePinnedConversation(conversation.id)} aria-label={pinnedConversationIds.includes(conversation.id) ? "Открепить диалог" : "Закрепить диалог"}><Star size={13}/></button>
          <button className="conversation-action delete" onClick={() => void deleteConversation(conversation.id)} aria-label="Удалить диалог"><Trash2 size={13}/></button>
        </div></Fragment>;
        })}
        {visibleConversations.length === 0 && <div className="history-empty">{historyQuery ? "Ничего не найдено" : "Пока нет диалогов"}</div>}
      </div>
      <div className="side-bottom"><div className="model-chip"><span className="pulse" /> Qwen</div><div className="side-caption">Ваш интеллектуальный помощник</div><button className="settings-open" type="button" onClick={() => setSettingsOpen(true)}><User size={14}/> Настройки</button></div>
    </aside>
    <section className="workspace">
      <header className="topbar"><button className="mobile-menu" aria-label={menuOpen ? "Закрыть меню" : "Открыть меню"} aria-expanded={menuOpen} aria-controls="deepai-sidebar" onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X /> : <Menu />}</button><div className="top-model"><span className="tiny-orb"><Sparkles size={13} /></span><span>Qwen</span><span className="model-label">ИИ-ассистент</span></div><div className="topbar-actions"><button className="export-chat" type="button" onClick={() => { setConversationSearchOpen((value) => !value); setConversationSearchQuery(""); }} disabled={!messages.length} title="Поиск в текущем диалоге" aria-label="Поиск в текущем диалоге"><Search size={14}/> Найти</button><button className="export-chat" type="button" onClick={exportCurrentConversation} disabled={!messages.length} title="Скачать текущий диалог в Markdown"><Download size={14}/> Экспорт</button><div className="connection">{status === "offline" ? <><WifiOff size={14}/> Нет связи</> : status === "needs-key" ? <><WifiOff size={14}/> Нужен API-ключ</> : <><Wifi size={14}/> {status === "checking" ? "Проверка" : "API-ключ настроен"}</>}</div></div>{authRequired && <button className="logout" onClick={() => void logout()}>Выйти</button>}</header>
      {conversationSearchOpen && <div className="conversation-search-bar"><Search size={15}/><input ref={conversationSearchRef} autoFocus value={conversationSearchQuery} onChange={(event) => setConversationSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); navigateConversationSearch(event.shiftKey ? -1 : 1); } if (event.key === "Escape") setConversationSearchOpen(false); }} placeholder="Найти в текущем диалоге" aria-label="Поиск в текущем диалоге"/><span className="conversation-search-count">{conversationMatches.length ? `${Math.max(0, conversationMatches.indexOf(conversationSearchIndex) + 1)}/${conversationMatches.length}` : "0/0"}</span><button type="button" onClick={() => navigateConversationSearch(-1)} disabled={!conversationMatches.length} aria-label="Предыдущее совпадение">↑</button><button type="button" onClick={() => navigateConversationSearch(1)} disabled={!conversationMatches.length} aria-label="Следующее совпадение">↓</button><button type="button" onClick={() => setConversationSearchOpen(false)} aria-label="Закрыть поиск"><X size={14}/></button></div>}
      {menuOpen && <button className="menu-backdrop" aria-label="Закрыть меню" onClick={() => setMenuOpen(false)} />}
      <div className="conversation" onScroll={(event) => { const element = event.currentTarget; const nearLatest = element.scrollHeight - element.scrollTop - element.clientHeight < 140; shouldAutoScroll.current = nearLatest; setShowLatestButton(!nearLatest && messages.length > 3); }}>
        {messages.length === 0 ? <div className="welcome">
          <div className="hero-orb"><span className="hero-glyph" aria-hidden="true" /></div>
          <h1 className="welcome-title">привет! что делаем?</h1>
          <div className="suggestions">{suggestions.map((item) => <button key={item} onClick={() => void send(item)}>{item}<span>↗</span></button>)}</div>
        </div> : <div className="messages" role="log" aria-live="polite" aria-relevant="additions text">{messages.map((message, index) => <article ref={(element) => { if (element) messageRefs.current.set(index, element); else messageRefs.current.delete(index); }} className={`message ${message.role} ${conversationSearchIndex === index ? "search-active" : conversationMatches.includes(index) ? "search-match" : ""}`} key={index}><div className="avatar">{message.role === "assistant" ? <Bot size={18}/> : <User size={18}/>}</div><div className="bubble"><div className="speaker">{message.role === "assistant" ? "DeepAi" : "Вы"}</div>{message.role === "assistant" && message.thinkingMode && <details className="thinking-panel" open={busy && index === messages.length - 1}><summary><BrainCircuit size={14}/> Размышление <span>{busy && index === messages.length - 1 ? "Анализирую запрос…" : "Глубокий анализ выполнен"}</span></summary><p>{message.reasoningSummary || "Модель выполняет более глубокий анализ задачи. Краткое объяснение подхода появится здесь, а ниже будет итоговый ответ."}</p></details>}{message.files?.map((file) => <div className="message-attachment" key={file.filename}><FileText size={14}/><span>{file.filename}</span></div>)}{message.images?.map((src, imageIndex) => <img className="message-image" key={imageIndex} src={src} alt="Прикреплённое изображение" />)}<div className="message-text"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown></div>{message.content && <div className="message-actions">{message.role === "assistant" && <button type="button" onClick={() => void copyMessage(message.content)} title="Скопировать ответ">{copiedMessage === message.content ? <Check size={13}/> : <Copy size={13}/>} {copiedMessage === message.content ? "Скопировано" : "Копировать"}</button>}{message.role === "user" && <button type="button" disabled={busy} onClick={() => editUserMessage(index)}><Pencil size={13}/> Изменить</button>}<button type="button" disabled={busy} onClick={() => branchFromMessage(index)}><GitBranch size={13}/> Создать ветку</button>{message.role === "assistant" && !busy && <button type="button" onClick={() => regenerateAssistant(index)} title="Повторить ответ и удалить последующие сообщения"><RefreshCw size={13}/> Повторить</button>}</div>}</div></article>)}{busy && <article className="message assistant"><div className="avatar"><Bot size={18}/></div><div className="bubble"><div className="speaker">DeepAi</div><div className="typing"><i/><i/><i/></div></div></article>}<div ref={endRef}/></div>}
      </div>
      {showLatestButton && <button className="scroll-latest" type="button" onClick={() => { shouldAutoScroll.current = true; setShowLatestButton(false); endRef.current?.scrollIntoView({ behavior: "smooth" }); }}><span className="scroll-latest-icon" aria-hidden="true">↓</span> К последнему сообщению</button>}
      <footer className={`composer-wrap ${draggingFiles ? "dragging-files" : ""}`} onDragEnter={(event: DragEvent<HTMLElement>) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDraggingFiles(true); } }} onDragOver={(event: DragEvent<HTMLElement>) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDragLeave={(event: DragEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false); }} onDrop={(event: DragEvent<HTMLElement>) => { event.preventDefault(); setDraggingFiles(false); void attachFiles(event.dataTransfer.files); }}>{draggingFiles && <div className="drop-overlay" aria-live="polite"><Paperclip size={22}/><strong>Отпустите файлы, чтобы прикрепить</strong><span>Документы, таблицы, презентации, код и архивы</span></div>}<div className="tool-toggles" aria-label="Инструменты для этого запроса">{toolCapabilities.webSearch && <button type="button" className={webSearchEnabled ? "active" : ""} aria-pressed={webSearchEnabled} onClick={() => setWebSearchEnabled((value) => !value)} disabled={busy}><Globe size={14}/> Поиск в интернете</button>}{toolCapabilities.codeInterpreter && <button type="button" className={codeInterpreterEnabled ? "active" : ""} aria-pressed={codeInterpreterEnabled} onClick={() => setCodeInterpreterEnabled((value) => !value)} disabled={busy}><Code2 size={14}/> Анализ кода</button>}<button type="button" className={thinkingModeEnabled ? "active" : ""} aria-pressed={thinkingModeEnabled} onClick={() => setThinkingModeEnabled((value) => !value)} disabled={busy} title="Более глубокий анализ; ответ может быть медленнее и расходовать больше токенов"><BrainCircuit size={14}/> Размышление</button></div>{attachmentError && <div className="attachment-error">{attachmentError}</div>}{pendingFiles.length > 0 && <div className="attachment-tray">{pendingFiles.map((file, index) => <div className="attachment-chip" key={file.name + index} title={file.name}>{file.kind === "image" ? <img className="attachment-thumb" src={file.data} alt=""/> : <FileText size={15}/>}<span>{file.name}</span><button type="button" onClick={() => setPendingFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Удалить вложение ${file.name}`}>×</button></div>)}</div>}<form className="composer" onSubmit={submit}><input ref={fileInputRef} className="file-input" type="file" multiple accept=".pdf,.txt,.rtf,.doc,.xls,.ppt,.docx,.docm,.dotx,.dotm,.xlsx,.xlsm,.xltx,.xltm,.pptx,.pptm,.potx,.potm,.ppsx,.ppsm,.odt,.ods,.odp,.png,.jpg,.jpeg,.webp,.bmp,.gif,.tif,.tiff,.csv,.tsv,.md,.json,.xml,.html,.htm,.yaml,.yml,.zip,.py,.js,.jsx,.ts,.tsx,.css,.sql,.java,.c,.h,.cpp,.hpp,.go,.rs,.sh,.toml,.ini,.log,.env,.properties,.bat,.ps1,.php,.rb,.swift,.kt,.cs,.r,.tex,.vue,.svelte,.ipynb,.apk,.exe" onChange={(event) => { void attachFiles(event.target.files); event.currentTarget.value = ""; }} /><button className="attach-button" type="button" onClick={() => { setImageDialogOpen(true); setImageError(""); }} aria-label="Создать изображение" title="Создать изображение"><Sparkles size={17}/></button><button className="attach-button" type="button" onClick={() => fileInputRef.current?.click()} aria-label="Прикрепить файлы"><Paperclip size={18}/></button><textarea ref={composerInputRef} aria-label="Сообщение для DeepAi" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} placeholder="Спросите о чём угодно..." maxLength={20000} rows={1} />{busy ? <button className="send stop" type="button" onClick={stopGeneration} aria-label="Остановить генерацию"><Square size={16}/></button> : <button className="send" disabled={!draft.trim() && pendingFiles.length === 0} aria-label="Отправить"><Send size={18}/></button>}</form><div className="disclaimer">DeepAi может ошибаться. Проверяйте важную информацию.</div>{syncWarning && <div className="usage-note" role="status">{syncWarning}</div>}{usage && <div className="usage-note">За UTC-день: {usage.requests}/{usage.limits.perDay} запросов · подтверждённые токены: вход {usage.inputTokens.toLocaleString("ru-RU")}, выход {usage.outputTokens.toLocaleString("ru-RU")}{(usage.providerUsage?.unavailableRequests ?? 0) > 0 && ` · статистика токенов отсутствует для ${usage.providerUsage?.unavailableRequests} запросов`}{usage.providerUsage && usage.providerUsage.reportedRequests > 0 && ` · подтверждено запросов с учётом токенов: ${usage.providerUsage.reportedRequests}`}</div>}</footer>
    </section>
    {imageDialogOpen && <div className="admin-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !imageBusy) setImageDialogOpen(false); }}>
      <section ref={imageDialogRef} tabIndex={-1} className="admin-dialog image-dialog" role="dialog" aria-modal="true" aria-labelledby="image-title">
        <div className="admin-dialog-head"><div><div className="admin-kicker">DEEPAI IMAGE</div><h2 id="image-title">Генератор изображений</h2></div><button className="admin-close" type="button" onClick={() => setImageDialogOpen(false)} disabled={imageBusy} aria-label="Закрыть">×</button></div>
        <form className="image-generator-form" onSubmit={(event) => void generateImage(event)}>
          <p className="image-footnote">Cloudflare Workers AI · FLUX.2 Klein 4B. Можно описывать изображение обычными словами на русском — DeepAi автоматически переведёт описание на английский перед генерацией. Бесплатная дневная квота Cloudflare; скорость зависит от загрузки сервиса.</p>
          <label htmlFor="image-prompt">Опишите изображение</label>
          <textarea id="image-prompt" value={imagePrompt} onChange={(event) => setImagePrompt(event.target.value)} maxLength={2048} rows={4} placeholder="Например: футуристический город ночью, кинематографичный свет, высокая детализация" required/>
          <div className="image-prompt-meta"><span>Чем точнее описание, тем лучше результат</span><span>{imagePrompt.length}/2048</span></div>
          <button type="submit" disabled={imageBusy || imageRetryAfter > 0 || !imagePrompt.trim()}>{imageBusy ? "Создаём…" : imageRetryAfter > 0 ? `Повторить через ${imageRetryAfter} сек.` : "Создать изображение"}</button>
        </form>
        {imageError && <p className="image-error" role="alert">{imageError}</p>}
        {imageBusy && <div className="image-loading" role="status" aria-live="polite"><span className="image-loading-indicator"/>Создаём изображение. Обычно это занимает некоторое время…</div>}
        {generatedImage && <div className="generated-image-result">
          <img src={generatedImage} alt="Созданное изображение"/>
          <div className="generated-image-actions">
            <a href={generatedImage} download={generatedImage.startsWith("data:image/jpeg") ? "deepai-image.jpg" : generatedImage.startsWith("data:image/webp") ? "deepai-image.webp" : "deepai-image.png"}><Download size={15}/> Сохранить изображение</a>
          </div>
        </div>}
        <p className="image-footnote">Модель генерации: FLUX.2 Klein 4B · Cloudflare Workers AI. Русские описания переводятся автоматически.</p>
      </section>
    </div>}
    {settingsOpen && <div className="admin-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false); }}>
      <section ref={settingsDialogRef} tabIndex={-1} className="admin-dialog settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="admin-dialog-head"><div><div className="admin-kicker">ПЕРСОНАЛИЗАЦИЯ</div><h2 id="settings-title">Настройки DeepAi</h2></div><button className="admin-close" onClick={() => setSettingsOpen(false)} aria-label="Закрыть">×</button></div>
        <div className="settings-section"><h3>Внешний вид</h3><p>Обе темы сохраняют монохромный стиль DeepAi.</p><div className="settings-choice"><button type="button" className={theme === "dark" ? "selected" : ""} onClick={() => setTheme("dark")}>Тёмная тема</button><button type="button" className={theme === "light" ? "selected" : ""} onClick={() => setTheme("light")}>Светлая тема</button></div></div>
        <div className="settings-section"><h3>Данные и приватность</h3><p>Экспортируйте резервную копию диалогов, проектов, закреплений и темы в JSON или восстановите её на этом устройстве.</p><button className="settings-action" type="button" onClick={exportData}>Экспортировать мои данные</button><input ref={importInputRef} className="file-input" type="file" accept="application/json,.json" onChange={(event) => { void importData(event.target.files?.[0]); }} /><button className="settings-action" type="button" onClick={() => importInputRef.current?.click()}>Импортировать резервную копию JSON</button><p className="settings-warning">Импорт объединяет данные по ID и может заменить совпадающие диалоги или проекты. Очистка удаляет локальную копию истории и проектов на этом устройстве. Серверные данные аккаунта не удаляются.</p><button className="settings-danger" type="button" onClick={clearLocalHistory}>Очистить локальные данные</button></div>
        <div className="settings-section"><h3>Аккаунт</h3>{accountMode ? <><div className="settings-readonly">Электронная почта: {accountEmail || "Загрузка…"}</div><form className="account-password-form" onSubmit={changeAccountPassword}><label htmlFor="account-current-password">Текущий пароль</label><input id="account-current-password" type="password" autoComplete="current-password" minLength={10} maxLength={256} value={currentAccountPassword} onChange={(event) => setCurrentAccountPassword(event.target.value)} required /><label htmlFor="account-new-password">Новый пароль</label><input id="account-new-password" type="password" autoComplete="new-password" minLength={10} maxLength={256} value={newAccountPassword} onChange={(event) => setNewAccountPassword(event.target.value)} required /><label htmlFor="account-confirm-new-password">Повторите новый пароль</label><input id="account-confirm-new-password" type="password" autoComplete="new-password" minLength={10} maxLength={256} value={confirmNewAccountPassword} onChange={(event) => setConfirmNewAccountPassword(event.target.value)} required />{confirmNewAccountPassword && newAccountPassword !== confirmNewAccountPassword && <p className="settings-warning" role="status">Пароли не совпадают.</p>}<button className="settings-action" type="submit" disabled={accountBusy || !currentAccountPassword || newAccountPassword.length < 10 || !confirmNewAccountPassword || newAccountPassword !== confirmNewAccountPassword}>{accountBusy ? "Сохранение…" : "Изменить пароль"}</button></form><form className="account-password-form" onSubmit={deleteAccount}><label htmlFor="delete-account-password">Подтвердите пароль для удаления аккаунта</label><input id="delete-account-password" type="password" autoComplete="current-password" maxLength={256} value={deleteAccountPassword} onChange={(event) => setDeleteAccountPassword(event.target.value)} required /><p className="settings-warning">Удалит аккаунт, серверную историю диалогов, проекты и настройки. Восстановить их будет нельзя.</p><button className="settings-danger" type="submit" disabled={accountBusy || !deleteAccountPassword}>{accountBusy ? "Обработка…" : "Удалить аккаунт и все серверные данные"}</button></form>{accountMessage && <p className="settings-warning" role="status" aria-live="polite">{accountMessage}</p>}</> : <p>Используется общий пароль доступа, заданный владельцем сервиса.</p>}</div>
        <div className="settings-section"><h3>Модель ИИ</h3><p>DeepAi работает только на Qwen. Выбор других моделей отключён.</p><div className="settings-readonly">Активная модель: Qwen ({status === "ready" ? "API-ключ настроен" : status === "needs-key" ? "требуется API-ключ" : "проверка подключения"})</div></div>
      </section>
    </div>}
    {adminDialogOpen && <div className="admin-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAdminDialogOpen(false); }}>
      <section ref={adminDialogRef} tabIndex={-1} className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-title">
        <div className="admin-dialog-head"><div><div className="admin-kicker">ЗАКРЫТЫЙ РАЗДЕЛ</div><h2 id="admin-title">Администрирование DeepAi</h2></div><button className="admin-close" onClick={() => setAdminDialogOpen(false)} aria-label="Закрыть">×</button></div>
        {adminOverview ? <>
          <div className="admin-status-line"><span className="admin-status-dot" /> Административная сессия активна · 30 минут</div>
          <div className="admin-grid">
            <div className="admin-stat"><span>Модель</span><strong>Qwen</strong></div>
            <div className="admin-stat"><span>API</span><strong>{adminOverview.service.apiConfigured ? "Ключ задан" : "Не настроен"}</strong></div>
            <div className="admin-stat"><span>База данных</span><strong>{adminOverview.service.databaseConfigured ? "Подключена" : "Не подключена"}</strong></div>
            <div className="admin-stat"><span>Запросов в минуту</span><strong>{adminOverview.limits.requestsPerMinute}</strong></div>
          </div>
          <button className="admin-lock" onClick={() => void lockAdmin()}>Завершить сеанс администратора</button>
        </> : <form className="admin-unlock-form" onSubmit={(event) => void unlockAdmin(event)}>
          <p>Введите секретный код администратора. Проверка выполняется сервером; код не сохраняется в браузере.</p>
          <input type="password" autoComplete="off" value={adminCode} onChange={(event) => setAdminCode(event.target.value)} placeholder="Код доступа" required />
          {adminError && <div className="auth-error">{adminError}</div>}
          <button type="submit" disabled={!adminCode.trim() || adminLoading}>{adminLoading ? "Проверка…" : "Открыть панель"}</button>
        </form>}
      </section>
    </div>}
  </main>;
}