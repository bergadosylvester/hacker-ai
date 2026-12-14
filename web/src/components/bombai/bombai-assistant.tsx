"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Bot, Loader2, Send, Square, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import { apiFetch, errorMessage } from "@/lib/api-fetch";
import { assertHelpReply, HELP_GUIDES } from "@/lib/bombai-help.mjs";
import { MOCK } from "@/lib/mock/enabled";

type ActionResult = {
  type: "enable_target_override" | "run_blueprint";
  status: "done" | "failed";
  detail: string;
  url?: string;
  pages?: number;
};
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: string[];
  actionResult?: ActionResult;
  team?: { names: string; independent: boolean };
};
const STARTERS = [
  "How do I create my first Blueprint?",
  "What should I do when a website returns HTTP 403?",
  "How do I fix a WhiteRabbitNeo connection error?",
  "How do I read the architecture and security outputs?",
];

export function BombAIAssistant() {
  const page = usePathname();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [guidesOpen, setGuidesOpen] = useState(false);
  const request = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (open && (messages.length > 0 || busy)) bottom.current?.scrollIntoView({ block: "nearest" });
  }, [open, messages.length, busy]);

  function clearChat() {
    request.current?.abort();
    request.current = null;
    setMessages([]);
    setDraft("");
    setError("");
    setBusy(false);
  }

  async function send(value = draft) {
    const question = value.trim();
    if (!question || question.length > 2000 || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const id = crypto.randomUUID();
    const history = messages
      .slice(-6)
      .map((message) => ({ role: message.role, content: message.content.slice(0, 2000) }));
    setMessages((previous) => [...previous, { id, role: "user", content: question }]);
    setDraft("");
    setError("");
    setBusy(true);
    setGuidesOpen(false);
    try {
      const response = await apiFetch("/bombai/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(!MOCK ? { "X-BombAI-Team": "1" } : {}) },
        signal: controller.signal,
        body: JSON.stringify({ question, history, page, language: document.documentElement.lang || "en" }),
      });
      if (!response.ok)
        throw new Error(
          await errorMessage(
            response,
            t("The assistant is unavailable. Check that BombAI and local Ollama are running."),
          ),
        );
      const reply = assertHelpReply(await response.json());
      if (request.current !== controller) return;
      const actionResult = reply.action_result as ActionResult | undefined;
      // Pre-fill the Blueprints URL so the collected target is one click away.
      if (actionResult?.type === "run_blueprint" && actionResult.status === "done" && actionResult.url) {
        try {
          sessionStorage.setItem("bombai:pending-url", actionResult.url);
        } catch {
          /* sessionStorage may be unavailable; the chat still shows the result. */
        }
      }
      setMessages((previous) => [
        ...previous,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: reply.answer,
          sources: reply.source_ids,
          actionResult,
          ...(reply.collaboration
            ? {
                team: {
                  names: reply.collaboration.participants.map((member: { name: string }) => member.name).join(" · "),
                  independent: reply.collaboration.independent_review,
                },
              }
            : {}),
        },
      ]);
    } catch (failure) {
      if (request.current !== controller) return;
      setMessages((previous) => previous.filter((message) => message.id !== id));
      setDraft(question);
      const message = failure instanceof Error ? failure.message : t("The assistant could not answer. Try again.");
      setError(controller.signal.aborted ? t("Assistant reply cancelled.") : message);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button className="fixed right-5 bottom-5 z-40 rounded-full px-4 shadow-lg" size="lg">
          <Bot aria-hidden="true" />
          {t("Ask BombAI")}
        </Button>
      </SheetTrigger>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader className="border-b pr-12">
          <SheetTitle className="flex items-center gap-2">
            <Bot aria-hidden="true" />
            {t("BombAI assistant")}
          </SheetTitle>
          <SheetDescription>
            {t("Step-by-step help powered by local WhiteRabbitNeo and BombAI guides.")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex items-center justify-between gap-2 border-b p-3">
          <Button
            variant={guidesOpen ? "secondary" : "outline"}
            size="sm"
            onClick={() => setGuidesOpen((value) => !value)}
            aria-expanded={guidesOpen}
          >
            {t("Built-in guides")}
          </Button>
          <Button variant="ghost" size="sm" onClick={clearChat} disabled={!messages.length && !error && !draft}>
            <Trash2 aria-hidden="true" />
            {t("Clear chat")}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {guidesOpen ? (
            <div className="space-y-3">
              <p className="text-muted-foreground text-xs">
                {t("These guides are available even when the model is offline.")}
              </p>
              {HELP_GUIDES.map((guide) => (
                <details key={guide.id} className="rounded-lg border p-3 text-sm">
                  <summary className="cursor-pointer font-medium">{t(guide.title)}</summary>
                  <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{guide.text}</p>
                  <Link
                    className="mt-3 inline-block text-primary underline"
                    href={guide.href}
                    onClick={() => setOpen(false)}
                  >
                    {t("Open relevant screen")}
                  </Link>
                </details>
              ))}
            </div>
          ) : (
            <>
              {!messages.length && (
                <div className="space-y-4">
                  <p className="text-sm">
                    {t(
                      "I can help you create Blueprints, understand the outputs, configure the local model and troubleshoot BombAI.",
                    )}
                  </p>
                  <div className="grid gap-2">
                    {STARTERS.map((question) => (
                      <Button
                        key={question}
                        variant="outline"
                        className="h-auto justify-start whitespace-normal py-3 text-left"
                        disabled={busy}
                        onClick={() => void send(t(question))}
                      >
                        {t(question)}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div role="log" aria-label={t("Assistant conversation")} aria-live="polite" className="space-y-4">
                {messages.map((message) => (
                  <div
                    key={message.id}
                    className={`mt-4 rounded-xl border p-3 text-sm ${message.role === "user" ? "ml-6 bg-muted" : "mr-2"}`}
                  >
                    <p className="mb-1 font-medium text-muted-foreground text-xs">
                      {message.role === "user" ? t("You") : t("BombAI assistant")}
                    </p>
                    <p className="whitespace-pre-wrap break-words">{message.content}</p>
                    {message.team && (
                      <p className="mt-2 text-muted-foreground text-xs">
                        {message.team.names} ·{" "}
                        {message.team.independent ? t("Peer reviewed") : t("Independent review unavailable")}
                      </p>
                    )}
                    {message.sources && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {message.sources.map((id) => {
                          const guide = HELP_GUIDES.find((entry) => entry.id === id);
                          return guide ? (
                            <Link
                              key={id}
                              href={guide.href}
                              className="rounded-md border px-2 py-1 text-primary text-xs underline"
                              onClick={() => setOpen(false)}
                            >
                              {t(guide.title)}
                            </Link>
                          ) : null;
                        })}
                      </div>
                    )}
                    {message.actionResult && (
                      <div
                        className={`mt-3 rounded-md border px-3 py-2 text-xs ${
                          message.actionResult.status === "done"
                            ? "border-emerald-500/40 bg-emerald-500/5"
                            : "border-destructive/40 bg-destructive/5"
                        }`}
                      >
                        <p className="font-medium">
                          {message.actionResult.status === "done" ? t("Done") : t("Could not complete")}
                        </p>
                        <p className="mt-0.5 break-words text-muted-foreground">{message.actionResult.detail}</p>
                        {message.actionResult.type === "run_blueprint" && message.actionResult.status === "done" && (
                          <Link
                            href="/function/blueprints"
                            className="mt-2 inline-block text-primary underline"
                            onClick={() => setOpen(false)}
                          >
                            {t("Open in Blueprints")}
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {busy && (
                  <p role="status" className="flex items-center gap-2 py-3 text-muted-foreground text-sm">
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    {t("Consulting BombAI guides. The local model may take a few minutes.")}
                  </p>
                )}
              </div>
              <div ref={bottom} />
            </>
          )}
          {error && (
            <div role="alert" className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <p>{error}</p>
              <Button variant="link" className="mt-2 h-auto px-0" onClick={() => setGuidesOpen(true)}>
                {t("Read the built-in guides")}
              </Button>
            </div>
          )}
        </div>
        <form
          className="space-y-2 border-t p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Label htmlFor="bombai-assistant-question">{t("Ask about using BombAI")}</Label>
          <Textarea
            id="bombai-assistant-question"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={2000}
            rows={3}
            disabled={busy}
            placeholder={t("Describe what you want to do or paste a non-sensitive error.")}
          />
          <div className="flex items-center justify-between gap-3">
            <p className="text-muted-foreground text-xs">
              {t(
                "Chat stays in this page session. Do not share secrets. When you ask, the assistant can enable the target override and run a blueprint; it never runs attacks or changes the sandbox.",
              )}
            </p>
            {busy ? (
              <Button
                key="stop"
                type="button"
                variant="outline"
                onClick={(event) => {
                  event.preventDefault();
                  request.current?.abort();
                }}
              >
                <Square aria-hidden="true" />
                {t("Stop")}
              </Button>
            ) : (
              <Button key="send" type="submit" disabled={!draft.trim()}>
                <Send aria-hidden="true" />
                {t("Send")}
              </Button>
            )}
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
