import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Bot, Menu, Plus, Send, Sparkles, Square, User, Wifi, WifiOff, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Message = { role: "user" | "assistant"; content: string };
type Conversation = { id: string; title: string; updatedAt: number; messages: Message[] };
type UsageStats = { dateUtc: string; requests: number; inputTokens: number; outputTokens: number; activeGenerations: number; limits: { perDay: number; inputTokens: number; outputTokens: number } };

function isMessage(value: unknown): value is Message {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (candidate.role === "user" || candidate.role === "assistant") && typeof candidate.content === "string";
}

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem("deepai-conversations");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is Conversation => item !== null && typeof item === "object" && typeof item.id === "string" && typeof item.title === "string" && typeof item.updatedAt === "number" && Array.isArray(item.messages) && item.messages.every(isMessage)).slice(0, 30);
  } catch { return []; }
}

function loadLegacyMessages(): Message[] {
  try {
    const raw = localStorage.getItem("deepai-chat-history");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isMessage).slice(-100);
  } catch { return []; }
}
type ServiceStatus = "checking" | "ready" | "needs-key" | "offline";
const suggestions = ["Объясни сложную тему простыми словами", "Помоги написать и проверить код", "Составь план обучения на неделю"];

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>(loadConversations);
  const [activeConversationId, setActiveConversationId] = useState(() => localStorage.getItem("deepai-active-conversation") || crypto.randomUUID());
  const [messages, setMessages] = useState<Message[]>(() => {
    const activeId = localStorage.getItem("deepai-active-conversation");
    const savedConversation = loadConversations().find((item) => item.id === activeId);
    return savedConversation?.messages ?? loadLegacyMessages();
  });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ServiceStatus>("checking");
  const [menuOpen, setMenuOpen] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [usage, setUsage] = useState<UsageStats | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const historyLoaded = useRef(false);
  const historySaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    fetch("/api/auth/status")
      .then((response) => response.json())
      .then((data: { required: boolean; authenticated: boolean }) => {
        setAuthRequired(data.required);
        setAuthenticated(data.authenticated);
      })
      .catch(() => setAuthRequired(false))
      .finally(() => setAuthChecking(false));
  }, []);
  useEffect(() => {
    fetch("/api/health").then(async (r) => {
      if (!r.ok) return setStatus("offline");
      const health = await r.json();
      setStatus(health.openaiConfigured ? "ready" : "needs-key");
    }).catch(() => setStatus("offline"));
  }, []);
  async function refreshUsage() {
    try {
      const response = await fetch("/api/usage");
      if (response.ok) setUsage(await response.json() as UsageStats);
    } catch { /* usage display is optional */ }
  }

  useEffect(() => {
    if (!authChecking && (!authRequired || authenticated)) void refreshUsage();
  }, [authChecking, authRequired, authenticated]);
  useEffect(() => {
    if (authChecking || (authRequired && !authenticated) || historyLoaded.current) return;
    let cancelled = false;
    fetch("/api/conversations")
      .then(async (response) => {
        if (!response.ok) throw new Error("Не удалось загрузить историю");
        return response.json() as Promise<{ conversations?: Array<{ id: string; messages: Message[]; updatedAt: number }> }>;
      })
      .then((data) => {
        if (cancelled) return;
        const remote = (data.conversations ?? []).filter((item) => typeof item.id === "string" && Array.isArray(item.messages));
        if (remote.length) {
          const mapped = remote.map((item) => ({
            id: item.id,
            title: item.messages.find((message) => message.role === "user")?.content.slice(0, 38) || "Новый чат",
            updatedAt: Number(item.updatedAt) || Date.now(),
            messages: item.messages
          })).sort((a, b) => b.updatedAt - a.updatedAt);
          setConversations(mapped);
          const active = mapped.find((item) => item.id === activeConversationId);
          if (active) setMessages(active.messages);
        }
      })
      .catch(() => { /* Keep the browser's local history if server sync is unavailable. */ })
      .finally(() => {
        if (!cancelled) historyLoaded.current = true;
      });
    return () => { cancelled = true; };
  }, [authChecking, authRequired, authenticated, activeConversationId]);

  useEffect(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), [messages, busy]);
  useEffect(() => {
    setConversations((current) => {
      const firstUserMessage = messages.find((message) => message.role === "user")?.content ?? "";
      const conversation: Conversation = { id: activeConversationId, title: firstUserMessage ? firstUserMessage.slice(0, 38) : "Новый чат", updatedAt: Date.now(), messages };
      return [conversation, ...current.filter((item) => item.id !== activeConversationId)].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30);
    });
  }, [messages, activeConversationId]);
  useEffect(() => {
    try {
      localStorage.setItem("deepai-conversations", JSON.stringify(conversations));
      localStorage.setItem("deepai-active-conversation", activeConversationId);
      localStorage.setItem("deepai-chat-history", JSON.stringify(messages));
    } catch { /* storage may be unavailable */ }
  }, [conversations, activeConversationId, messages]);
  useEffect(() => {
    if (!historyLoaded.current || (authRequired && !authenticated)) return;
    const active = conversations.find((item) => item.id === activeConversationId);
    if (!active) return;
    if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
    historySaveTimer.current = setTimeout(() => {
      void fetch(`/api/conversations/${encodeURIComponent(active.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: active.messages })
      }).catch(() => { /* Local history remains available when server sync is offline. */ });
    }, 900);
    return () => {
      if (historySaveTimer.current) clearTimeout(historySaveTimer.current);
    };
  }, [conversations, activeConversationId, authRequired, authenticated]);

  async function send(text = draft) {
    const value = text.trim();
    if (!value || busy) return;
    const next = [...messages, { role: "user" as const, content: value }];
    setMessages(next);
    setDraft("");
    setBusy(true);
    const controller = new AbortController();
    activeRequest.current = controller;
    const assistantMessage: Message = { role: "assistant", content: "" };
    setMessages([...next, assistantMessage]);
    try {
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
        body: JSON.stringify({ messages: next.slice(-60) }),
        signal: controller.signal
      });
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

      const processLine = (line: string) => {
        if (!line.startsWith("data: ")) return;
        const payload = JSON.parse(line.slice(6)) as { delta?: string; error?: string };
        if (payload.error) throw new Error(payload.error);
        if (payload.delta) {
          answer += payload.delta;
          setMessages([...next, { role: "assistant", content: answer }]);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) processLine(line.trimEnd());
      }
      buffer += decoder.decode();
      if (buffer.trim()) processLine(buffer.trimEnd());
      if (!answer) setMessages([...next, { role: "assistant", content: "Модель вернула пустой ответ. Попробуйте ещё раз." }]);
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) {
        const reason = error instanceof Error ? error.message : "Неизвестная ошибка";
        setMessages((current) => current.map((message, index) => index === current.length - 1 && message.role === "assistant" ? { ...message, content: message.content ? `${message.content}\n\n_Ошибка: ${reason}_` : `Не получилось получить ответ: ${reason}` } : message));
      }
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      setBusy(false);
      void refreshUsage();
    }
  }

  function stopGeneration() {
    activeRequest.current?.abort();
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    setAuthError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось войти");
      setAuthenticated(true);
      setPassword("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Ошибка входа");
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    setAuthenticated(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  if (authChecking) return <main className="auth-screen"><div className="auth-card">Подключение к DeepAi…</div></main>;
  if (authRequired && !authenticated) return <main className="auth-screen">
    <form className="auth-card" onSubmit={login}>
      <div className="brand-mark"><Sparkles size={22} /></div>
      <h1>Добро пожаловать в DeepAi</h1>
      <p>Введите пароль доступа, чтобы продолжить.</p>
      <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Пароль доступа" required />
      {authError && <div className="auth-error">{authError}</div>}
      <button type="submit" disabled={!password.trim()}>Войти</button>
    </form>
  </main>;

  return <main className="shell">
    <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
      <div className="brand"><div className="brand-mark"><span className="brand-glyph" aria-hidden="true" /></div><span>Deep<span className="accent">Ai</span></span></div>
      <button className="new-chat" onClick={() => { setActiveConversationId(crypto.randomUUID()); setMessages([]); setMenuOpen(false); }}><Plus size={17} /> Новый чат</button>
      <div className="conversation-list">
        {conversations.map((conversation) => <button key={conversation.id} className={"conversation-link " + (conversation.id === activeConversationId ? "active" : "")} onClick={() => { setActiveConversationId(conversation.id); setMessages(conversation.messages); setMenuOpen(false); }}><span>{conversation.title}</span></button>)}
      </div>
      <div className="side-bottom"><div className="model-chip"><span className="pulse" /> GPT-6.3 Astra</div><div className="side-caption">Ваш интеллектуальный помощник</div></div>
    </aside>
    <section className="workspace">
      <header className="topbar"><button className="mobile-menu" aria-label={menuOpen ? "Закрыть меню" : "Открыть меню"} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X /> : <Menu />}</button><div className="top-model"><span className="tiny-orb"><Sparkles size={13} /></span> GPT-6.3 Astra <span className="model-label">Мощная модель</span></div><div className="connection">{status === "offline" ? <><WifiOff size={14}/> Нет связи</> : status === "needs-key" ? <><WifiOff size={14}/> Нужен API-ключ</> : <><Wifi size={14}/> {status === "checking" ? "Проверка" : "Сервис готов"}</>}</div>{authRequired && <button className="logout" onClick={() => void logout()}>Выйти</button>}</header>
      {menuOpen && <button className="menu-backdrop" aria-label="Закрыть меню" onClick={() => setMenuOpen(false)} />}
      <div className="conversation">
        {messages.length === 0 ? <div className="welcome">
          <div className="hero-orb"><span className="hero-glyph" aria-hidden="true" /></div>
          <h1 className="welcome-title">привет! что делаем?</h1>
          <div className="suggestions">{suggestions.map((item) => <button key={item} onClick={() => void send(item)}>{item}<span>↗</span></button>)}</div>
        </div> : <div className="messages">{messages.map((message, index) => <article className={`message ${message.role}`} key={index}><div className="avatar">{message.role === "assistant" ? <Bot size={18}/> : <User size={18}/>}</div><div className="bubble"><div className="speaker">{message.role === "assistant" ? "DeepAi" : "Вы"}</div><div className="message-text"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown></div></div></article>)}{busy && <article className="message assistant"><div className="avatar"><Bot size={18}/></div><div className="bubble"><div className="speaker">DeepAi</div><div className="typing"><i/><i/><i/></div></div></article>}<div ref={endRef}/></div>}
      </div>
      <footer className="composer-wrap"><form className="composer" onSubmit={submit}><textarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} placeholder="Спросите о чём угодно..." maxLength={20000} rows={1} />{busy ? <button className="send stop" type="button" onClick={stopGeneration} aria-label="Остановить генерацию"><Square size={16}/></button> : <button className="send" disabled={!draft.trim()} aria-label="Отправить"><Send size={18}/></button>}</form><div className="disclaimer">DeepAi может ошибаться. Проверяйте важную информацию.</div>{usage && <div className="usage-note">За UTC-день: {usage.requests}/{usage.limits.perDay} запросов · вход: {usage.inputTokens.toLocaleString("ru-RU")} токенов · выход: {usage.outputTokens.toLocaleString("ru-RU")} токенов</div>}</footer>
    </section>
  </main>;
}